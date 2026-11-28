const { transferRecord, transferError } = require('./transfer.domain');

const transferSchemaSql = `
        CREATE TABLE IF NOT EXISTS cash_transfers (
            id UUID PRIMARY KEY,
            session_id VARCHAR(80) NOT NULL REFERENCES app_sessions(session_id),
            principal BIGINT NOT NULL CHECK (principal > 0),
            fee BIGINT NOT NULL CHECK (fee >= 0),
            cash_received BIGINT NOT NULL CHECK (cash_received >= principal + fee),
            bank TEXT NOT NULL DEFAULT '',
            reference TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_by INTEGER NOT NULL REFERENCES app_users(id),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            cancelled_at TIMESTAMPTZ,
            cancel_reason TEXT
        );
        CREATE INDEX IF NOT EXISTS cash_transfers_session_idx ON cash_transfers (session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS cash_transfers_created_idx ON cash_transfers (created_at);
        ALTER TABLE cash_transfers ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'TRANSFER'
            CHECK (service_type IN ('TRANSFER', 'ELECTRICITY'));
        ALTER TABLE cash_transfers ADD COLUMN IF NOT EXISTS rounding BIGINT NOT NULL DEFAULT 0
            CHECK (rounding >= 0 AND rounding < 100 AND rounding <= fee AND (service_type = 'ELECTRICITY' OR rounding = 0));
        CREATE UNIQUE INDEX IF NOT EXISTS cash_transfers_bank_reference_idx
            ON cash_transfers (lower(bank), lower(reference)) WHERE service_type = 'TRANSFER' AND reference <> '' AND cancelled_at IS NULL;
        DROP INDEX IF EXISTS cash_transfers_reference_idx;
`;

const listSql = `SELECT t.*, COALESCE(u.display_name, u.username) AS staff
    FROM cash_transfers t JOIN app_users u ON u.id = t.created_by`;

function entity(row) {
    if (!row) return null;
    return {
        id: row.id, serviceType: row.service_type || 'TRANSFER', sessionId: row.session_id,
        createdBy: row.created_by, principal: Number(row.principal), fee: Number(row.fee),
        rounding: Number(row.rounding || 0), cashReceived: Number(row.cash_received),
        change: Number(row.cash_received) - Number(row.principal) - Number(row.fee),
        bank: row.bank, reference: row.reference, note: row.note, createdAt: row.created_at,
        cancelledAt: row.cancelled_at, cancelReason: row.cancel_reason, staff: row.staff || '',
    };
}

async function transferClosingTotals(client, sessionId, serviceType = 'TRANSFER') {
    const { rows: [row] } = await client.query(`
        SELECT COUNT(*) AS records, COUNT(*) FILTER (WHERE cancelled_at IS NULL) AS count,
               SUM(principal) FILTER (WHERE cancelled_at IS NULL) AS principal,
               SUM(fee) FILTER (WHERE cancelled_at IS NULL) AS fee,
               SUM(rounding) FILTER (WHERE cancelled_at IS NULL) AS rounding,
               SUM(cash_received) FILTER (WHERE cancelled_at IS NULL) AS cash,
               SUM(cash_received - principal - fee) FILTER (WHERE cancelled_at IS NULL) AS change
        FROM cash_transfers WHERE session_id = $1 AND service_type = $2
    `, [sessionId, serviceType]);
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

async function transferRecordsByDateRange(client, startDate, endDate) {
    const { rows } = await client.query(`
        SELECT t.*, COALESCE(u.display_name, u.username, 'system') AS staff
        FROM cash_transfers t LEFT JOIN app_users u ON u.id = t.created_by
        WHERE t.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Bangkok')
          AND t.created_at < ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
        ORDER BY t.created_at DESC, t.id DESC
    `, [startDate, endDate]);
    return rows.map(row => transferRecord(entity(row)));
}

function createTransferRepository({ pool, ensureOpenAppSession, logAudit }) {
    return {
        async list(sessionId, serviceType) {
            const [totals, records, settings] = await Promise.all([
                transferClosingTotals(pool, sessionId, serviceType),
                pool.query(`${listSql} WHERE session_id = $1 AND service_type = $2 ORDER BY created_at DESC, id DESC LIMIT 100`, [sessionId, serviceType]),
                pool.query('SELECT default_fee, electricity_fee FROM transfer_settings'),
            ]);
            return { totals, records: records.rows.map(row => entity(row)),
                defaultFee: Number(settings.rows[0]?.[serviceType === 'ELECTRICITY' ? 'electricity_fee' : 'default_fee'] ?? 0) };
        },
        async listByMonth(start) {
            const { rows } = await pool.query(`${listSql}
                WHERE t.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Bangkok')
                  AND t.created_at < (($1::date + INTERVAL '1 month') AT TIME ZONE 'Asia/Bangkok')
                ORDER BY t.created_at DESC, t.id DESC`, [start]);
            return rows.map(row => transferRecord(entity(row)));
        },
        async transaction(work) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await work({
                    updateDefaultFee: defaultFee => client.query(`
                        INSERT INTO transfer_settings (default_fee) VALUES ($1)
                        ON CONFLICT (singleton) DO UPDATE SET default_fee = EXCLUDED.default_fee`, [defaultFee]),
                    auditDefaultFee: (actor, defaultFee) => logAudit(client, { user: actor }, 'UPDATE', 'TRANSFER_SETTINGS', 'default_fee', null, null, { defaultFee }),
                    requireOpenSession: async sessionId => (await ensureOpenAppSession(sessionId, client)).session_id,
                    async insert(sessionId, payment, actorId) {
                        const { id, principal, fee, cashReceived, bank, reference, note, serviceType, rounding } = payment;
                        const { rows: [row] } = await client.query(`
                            INSERT INTO cash_transfers (id, session_id, principal, fee, cash_received, bank, reference, note, created_by, service_type, rounding)
                            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                            ON CONFLICT (id) DO NOTHING RETURNING *
                        `, [id, sessionId, principal, fee, cashReceived, bank, reference, note, actorId, serviceType, rounding]);
                        return entity(row);
                    },
                    async findById(id) {
                        const { rows: [row] } = await client.query(`${listSql} WHERE t.id = $1`, [id]);
                        return entity(row);
                    },
                    async lock(sessionId, id, serviceType) {
                        const { rows: [row] } = await client.query(
                            'SELECT * FROM cash_transfers WHERE session_id = $1 AND id = $2 AND service_type = $3 FOR UPDATE', [sessionId, id, serviceType]);
                        return entity(row);
                    },
                    async cancel(id, reason) {
                        const { rows: [row] } = await client.query(
                            'UPDATE cash_transfers SET cancelled_at = NOW(), cancel_reason = $2 WHERE id = $1 RETURNING *', [id, reason]);
                        return entity(row);
                    },
                    resetClosingCheck: (sessionId, serviceType) => client.query(
                        'DELETE FROM app_session_closing_checks WHERE session_id = $1 AND section = $2', [sessionId, serviceType]),
                    audit: (actor, action, serviceType, id, reason, before, after) => logAudit(
                        client, { user: actor }, action, serviceType === 'ELECTRICITY' ? 'ELECTRICITY_PAYMENT' : 'CASH_TRANSFER', id, reason, before, after),
                });
                await client.query('COMMIT');
                return result;
            } catch (error) {
                await client.query('ROLLBACK');
                if (error.constraint === 'cash_transfers_bank_reference_idx') throw transferError(409, 'เลขอ้างอิงนี้มีรายการรับโอนแล้ว');
                throw error;
            } finally {
                client.release();
            }
        },
    };
}

module.exports = { transferSchemaSql, createTransferRepository, transferClosingTotals, transferRecordsByDateRange };
