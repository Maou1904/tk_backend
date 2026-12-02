// Only reviewed product IDs enter the cart. Prices and stock always come from SQL.
function registerPosVoiceCart(app, { pool, ensureCartSession, getCartResponse }) {
    app.post('/api/pos-sessions/:sessionId/cart/voice-items', async (req, res) => {
        const items = req.body?.items;
        if (!Array.isArray(items) || !items.length || items.length > 10 || items.some(l => !l
            || !Number.isSafeInteger(l.productId) || l.productId < 1
            || !Number.isSafeInteger(l.quantity) || l.quantity < 1 || l.quantity > 1000
            || typeof l.unit !== 'string' || !l.unit.trim() || l.unit.length > 30)
            || new Set(items.map(l => l.productId)).size !== items.length) {
            return res.status(400).json({ error: 'กรุณาระบุสินค้า จำนวนเต็ม 1–1,000 และหน่วยให้ครบ' });
        }
        let client;
        try {
            client = await pool.connect();
            await client.query('BEGIN');
            // ensureCartSession locks the cart session via its upsert, as the scan route does.
            const sessionId = await ensureCartSession(req.params.sessionId, client);
            const ids = items.map(l => l.productId).sort((a, b) => a - b);
            const { rows: products } = await client.query('SELECT id, barcode, name, price, stock, unit FROM products WHERE id = ANY($1::int[]) AND active = TRUE AND price > 0 ORDER BY id FOR UPDATE', [ids]);
            const { rows: cart } = await client.query('SELECT product_id, quantity FROM pos_cart_items WHERE session_id = $1', [sessionId]);
            for (const line of items) {
                const product = products.find(p => p.id === line.productId);
                if (!product || product.unit !== line.unit) throw Object.assign(new Error('สินค้า หรือหน่วยขายเปลี่ยนไป กรุณาตรวจรายการใหม่'), { statusCode: 409 });
                const existing = Number(cart.find(p => p.product_id === line.productId)?.quantity || 0);
                if (existing + line.quantity > Number(product.stock)) throw Object.assign(new Error(`${product.name} คงเหลือ ${product.stock} ${product.unit} จำนวนรวมในบิลเกินสต็อก`), { statusCode: 409 });
            }
            for (const line of items) {
                const p = products.find(p => p.id === line.productId);
                await client.query(`INSERT INTO pos_cart_items (session_id, product_id, barcode, name, price, quantity, discount, item_type)
                    VALUES ($1, $2, $3, $4, $5, $6, 0, 'PRODUCT')
                    ON CONFLICT (session_id, product_id) DO UPDATE SET quantity = pos_cart_items.quantity + EXCLUDED.quantity,
                    barcode = EXCLUDED.barcode, name = EXCLUDED.name, price = EXCLUDED.price, updated_at = NOW()`,
                [sessionId, p.id, p.barcode || '', p.name, p.price, line.quantity]);
            }
            const response = await getCartResponse(sessionId, client);
            await client.query('COMMIT');
            res.status(201).json(response);
        } catch (error) {
            if (client) await client.query('ROLLBACK');
            res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'เพิ่มรายการไม่สำเร็จ กรุณาลองใหม่' });
        } finally { client?.release(); }
    });
}
module.exports = { registerPosVoiceCart };
