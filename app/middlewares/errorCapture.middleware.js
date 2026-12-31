import { logSystemError } from '../utils/errorLogger.js';

/**
 * Middleware that automatically captures any HTTP error response (statusCode >= 400)
 * without altering existing response payloads or blocking the response.
 */
export const errorCaptureMiddleware = (req, res, next) => {
    let capturedBody = null;

    const originalJson = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode >= 400 && capturedBody === null) {
            capturedBody = body;
        }
        return originalJson(body);
    };

    const originalSend = res.send.bind(res);
    res.send = (body) => {
        if (res.statusCode >= 400 && capturedBody === null) {
            capturedBody = body;
        }
        return originalSend(body);
    };

    res.on('finish', () => {
        if (res.statusCode < 400) return;
        if (res.locals?._errorLogged) return;

        // Avoid logging the admin error-log endpoints themselves if a query validation 400 occurs? Still useful, or skip infinite loops.
        let extractedMessage = `HTTP ${res.statusCode} Error`;
        if (capturedBody && typeof capturedBody === 'object') {
            extractedMessage =
                capturedBody.errors?.[0]?.message ||
                capturedBody.result?.message ||
                capturedBody.message ||
                capturedBody.error ||
                extractedMessage;
        } else if (typeof capturedBody === 'string' && capturedBody.trim()) {
            extractedMessage = capturedBody.slice(0, 500);
        }

        void logSystemError({
            req,
            res,
            statusCode: res.statusCode,
            errorMessage: extractedMessage,
            errorDetails: capturedBody && typeof capturedBody === 'object'
                ? { response: capturedBody }
                : (capturedBody ? { responseText: String(capturedBody).slice(0, 500) } : null)
        });
    });

    next();
};
