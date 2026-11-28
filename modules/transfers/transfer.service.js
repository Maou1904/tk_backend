const { transferError, paymentInput, cancellationInput, matchesPayment, transferRecord, satang } = require('./transfer.domain');

// Use cases depend on a repository contract, without Express or database-driver imports.
function createTransferService(repository) {
    return {
        async updateDefaultFee(value, actor) {
            const defaultFee = satang(value);
            await repository.transaction(async transaction => {
                await transaction.updateDefaultFee(defaultFee);
                await transaction.auditDefaultFee(actor, defaultFee);
            });
            return { defaultFee };
        },
        async list(sessionId, serviceType) {
            const data = await repository.list(sessionId, serviceType);
            return { ...data, records: data.records.map(transferRecord) };
        },
        async create(sessionId, serviceType, input, actor) {
            const payment = paymentInput(serviceType, input);
            return repository.transaction(async transaction => {
                const openSessionId = await transaction.requireOpenSession(sessionId);
                const entity = await transaction.insert(openSessionId, payment, actor.id);
                if (!entity) {
                    const existing = await transaction.findById(payment.id);
                    if (!matchesPayment(existing, payment, openSessionId, actor.id)) {
                        throw transferError(409, 'รหัสนี้ถูกใช้บันทึกรายการแล้ว');
                    }
                    return transferRecord(existing);
                }
                await transaction.resetClosingCheck(openSessionId, serviceType);
                const record = transferRecord(entity);
                await transaction.audit(actor, 'CREATE', serviceType, record.id, null, null, record);
                return record;
            });
        },
        async cancel(sessionId, serviceType, id, reason, actor) {
            const cancellation = cancellationInput(id, reason);
            return repository.transaction(async transaction => {
                const openSessionId = await transaction.requireOpenSession(sessionId);
                const before = await transaction.lock(openSessionId, cancellation.id, serviceType);
                if (!before) throw transferError(404, serviceType === 'ELECTRICITY' ? 'ไม่พบรายการจ่ายค่าไฟ' : 'ไม่พบรายการรับโอน');
                if (before.cancelledAt) return transferRecord(before);
                const entity = await transaction.cancel(cancellation.id, cancellation.reason);
                await transaction.resetClosingCheck(openSessionId, serviceType);
                const record = transferRecord(entity);
                await transaction.audit(actor, 'CANCEL', serviceType, record.id, cancellation.reason, transferRecord(before), record);
                return record;
            });
        },
    };
}

module.exports = { createTransferService };
