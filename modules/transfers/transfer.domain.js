function transferError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

function identifier(value) {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
        throw transferError(400, 'รหัสรายการไม่ถูกต้อง');
    }
    return value;
}

function satang(value, minimum = 0) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > 99999999999) {
        throw transferError(400, 'กรุณากรอกจำนวนเงินให้ถูกต้อง');
    }
    return value;
}

function clean(value, limit = 250) {
    const result = typeof value === 'string' ? value.trim() : '';
    if (result.length > limit) throw transferError(400, `ข้อความต้องไม่เกิน ${limit} ตัวอักษร`);
    return result;
}

function paymentInput(serviceType, input) {
    const id = identifier(input.id);
    const principal = satang(input.principal, 1);
    const fee = satang(input.fee);
    // fee includes the rounding portion; principal always stays as on the bill.
    const rounding = satang(input.rounding ?? 0);
    if (rounding > 99 || rounding > fee || (serviceType !== 'ELECTRICITY' && rounding !== 0)) {
        throw transferError(400, 'ส่วนปัดเศษไม่ถูกต้อง');
    }
    if (input.rounding !== undefined && serviceType === 'ELECTRICITY' &&
        rounding !== (100 - (principal + fee - rounding) % 100) % 100) {
        throw transferError(400, 'ยอดจ่ายค่าไฟต้องปัดยอดรวมขึ้นเป็นบาทเต็ม');
    }
    const cashReceived = satang(input.cashReceived);
    const bank = clean(input.bank, 60);
    const reference = clean(input.reference, 100);
    const note = clean(input.note);
    if (cashReceived < principal + fee) throw transferError(400, 'เงินสดรับต่ำกว่ายอดที่ต้องเก็บ');
    if (serviceType === 'TRANSFER' && reference && !bank) throw transferError(400, 'กรุณาระบุธนาคารพร้อมเลขอ้างอิง');
    return { id, serviceType, principal, fee, rounding, cashReceived, bank, reference, note };
}

function cancellationInput(id, reason) {
    const result = { id: identifier(id), reason: clean(reason) };
    if (!result.reason) throw transferError(400, 'กรุณาระบุเหตุผลที่ยกเลิก');
    return result;
}

function matchesPayment(existing, payment, sessionId, actorId) {
    return existing && existing.sessionId === sessionId && existing.createdBy === actorId &&
        ['serviceType', 'principal', 'fee', 'rounding', 'cashReceived', 'bank', 'reference', 'note']
            .every(key => existing[key] === payment[key]);
}

function transferRecord(entity) {
    const { id, serviceType, principal, fee, rounding, cashReceived, change, bank, reference, note,
        createdAt, cancelledAt, cancelReason, staff } = entity;
    return { id, serviceType, principal, fee, rounding, cashReceived, change, bank, reference, note,
        createdAt, cancelledAt, cancelReason, staff };
}

module.exports = { transferError, paymentInput, cancellationInput, matchesPayment, transferRecord, satang };
