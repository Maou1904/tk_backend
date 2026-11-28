function createTransferController(service, serviceType) {
    return {
        async list(req, res) {
            res.json(await service.list(req.params.sessionId, serviceType));
        },
        async create(req, res) {
            const record = await service.create(req.params.sessionId, serviceType, req.body, req.user);
            res.status(201).json(record);
        },
        async cancel(req, res) {
            res.json(await service.cancel(req.params.sessionId, serviceType, req.params.id, req.body.reason, req.user));
        },
    };
}

function handle(handler) {
    return async (req, res) => {
        try {
            await handler(req, res);
        } catch (error) {
            if (!error.statusCode) console.error(error.message);
            res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'ระบบบันทึกข้อมูลขัดข้อง กรุณาลองอีกครั้ง' });
        }
    };
}

function registerTransferRoutes(app, { requireOwner, service }) {
    app.put('/api/transfer-settings', requireOwner, handle(async (req, res) => {
        res.json(await service.updateDefaultFee(req.body.defaultFee, req.user));
    }));
    for (const serviceType of ['TRANSFER', 'ELECTRICITY']) {
        const path = `/api/app-sessions/:sessionId/${serviceType === 'ELECTRICITY' ? 'electricity' : 'transfers'}`;
        const controller = createTransferController(service, serviceType);
        app.get(path, requireOwner, handle(controller.list));
        app.post(path, requireOwner, handle(controller.create));
        app.post(`${path}/:id/cancel`, requireOwner, handle(controller.cancel));
    }
}

module.exports = { createTransferController, registerTransferRoutes };
