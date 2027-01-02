import crypto from 'crypto';
import pool from '../../config/dbConfig.js';
import { sendSMS } from '../../helpers/sms.helper.js';
import { getOrCreateWallet } from './wallets.service.js';
import { DUMMY_USER } from '../../config/constant/constant.js';
import logger from '../../utils/logger.js';

export const WALLET_OTP_BALANCE_THRESHOLD = 5000;
const OTP_EXPIRY_MINUTES = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 3;

// Per-browser/device daily verification map: `${userId}:${deviceId}` -> 'YYYY-MM-DD' (IST)
const verifiedDeviceCache = new Map();

const normalizeDeviceId = (deviceId) => {
    const clean = String(deviceId || '').trim();
    return clean ? clean.slice(0, 128) : null;
};

const isDeviceVerifiedToday = async (userId, deviceId, todayIST) => {
    const cleanDeviceId = normalizeDeviceId(deviceId);
    if (cleanDeviceId) {
        return verifiedDeviceCache.get(`${userId}:${cleanDeviceId}`) === todayIST;
    }
    try {
        const [[row]] = await pool.query(
            `SELECT DATE_FORMAT(verified_ist_date, '%Y-%m-%d') AS verified_ist_date
             FROM wallet_daily_otp
             WHERE user_id = ?
             LIMIT 1`,
            [userId]
        );
        return Boolean(row && row.verified_ist_date === todayIST);
    } catch (err) {
        logger.warn('[WalletDailyOTP] Status lookup warning (ensure wallet_daily_otp table exists)', { error: err.message });
        return false;
    }
};

const hashOTP = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

/**
 * Return current date string (YYYY-MM-DD) in Indian Standard Time (IST / Asia/Kolkata).
 * Automatically rolls over at 12:00 AM IST.
 */
export const getCurrentISTDate = () => {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
};

const maskPhone = (phone) => {
    const clean = String(phone || '').trim();
    if (clean.length <= 4) return clean;
    return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
};

/**
 * Get dynamic daily wallet OTP security status for the authenticated user.
 */
export const getWalletSecurityStatusService = async (userId, deviceId = null) => {
    const wallet = await getOrCreateWallet(userId);
    const balance = parseFloat(wallet.balance) || 0;
    const requiresDailyOtp = balance > WALLET_OTP_BALANCE_THRESHOLD;
    const todayIST = getCurrentISTDate();

    const verifiedToday = requiresDailyOtp
        ? await isDeviceVerifiedToday(userId, deviceId, todayIST)
        : false;

    return {
        balance,
        threshold: WALLET_OTP_BALANCE_THRESHOLD,
        requires_daily_otp: requiresDailyOtp,
        verified_today: verifiedToday,
        otp_required_now: requiresDailyOtp && !verifiedToday,
        ist_date: todayIST
    };
};

/**
 * Send a single-use daily wallet OTP (valid for 5 minutes) to the user's registered mobile number.
 */
export const sendWalletDailyOtpService = async (userId, deviceId = null) => {
    const [[user]] = await pool.query(
        'SELECT id, phone, is_active FROM user_master WHERE id = ? LIMIT 1',
        [userId]
    );
    if (!user || user.is_active === 0) {
        return { success: false, statusCode: 404, message: 'User account not found or inactive.' };
    }
    if (!user.phone) {
        return { success: false, statusCode: 400, message: 'Registered mobile number not found.' };
    }

    const wallet = await getOrCreateWallet(userId);
    const balance = parseFloat(wallet.balance) || 0;
    if (balance <= WALLET_OTP_BALANCE_THRESHOLD) {
        return {
            success: true,
            statusCode: 200,
            message: 'Daily OTP verification is not required for wallet balances of ₹5,000 or below.',
            data: { otp_required: false, balance }
        };
    }

    const todayIST = getCurrentISTDate();
    const verifiedToday = await isDeviceVerifiedToday(userId, deviceId, todayIST);
    if (verifiedToday) {
        return {
            success: true,
            statusCode: 200,
            message: 'Wallet is already verified for today.',
            data: { otp_required: false, verified_today: true, balance }
        };
    }

    const [[existing]] = await pool.query(
        `SELECT TIMESTAMPDIFF(SECOND, last_sent_at, NOW()) AS seconds_since_last_send
         FROM wallet_daily_otp
         WHERE user_id = ?
         LIMIT 1`,
        [userId]
    );

    if (existing && existing.seconds_since_last_send !== null && existing.seconds_since_last_send < OTP_RESEND_COOLDOWN_SECONDS) {
        const waitSeconds = Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - existing.seconds_since_last_send);
        return {
            success: false,
            statusCode: 429,
            message: `Please wait ${waitSeconds} seconds before requesting another OTP.`
        };
    }

    const normalizedPhone = String(user.phone).replace(/\D/g, '').slice(-10);
    const dummyDigits = String(DUMMY_USER.PHONE || '').replace(/\D/g, '').slice(-10);
    const isDummy = user.phone === DUMMY_USER.PHONE || (dummyDigits && normalizedPhone === dummyDigits);
    const otp = isDummy ? DUMMY_USER.OTP : Math.floor(1000 + Math.random() * 9000).toString();
    const otpHash = hashOTP(otp);

    await pool.query(
        `INSERT INTO wallet_daily_otp (user_id, otp_hash, otp_expires_at, otp_attempts, last_sent_at)
         VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), 0, NOW())
         ON DUPLICATE KEY UPDATE
            otp_hash = VALUES(otp_hash),
            otp_expires_at = VALUES(otp_expires_at),
            otp_attempts = 0,
            last_sent_at = NOW()`,
        [userId, otpHash, OTP_EXPIRY_MINUTES]
    );

    if (isDummy) {
        return {
            success: true,
            statusCode: 200,
            message: 'Daily wallet OTP sent (Dummy Bypass Mode).',
            data: {
                otp_required: true,
                masked_phone: maskPhone(user.phone),
                expires_in_seconds: OTP_EXPIRY_MINUTES * 60,
                resend_cooldown_seconds: OTP_RESEND_COOLDOWN_SECONDS
            }
        };
    }

    const smsResult = await sendSMS(
        normalizedPhone,
        `Your ShopToSave OTP is ${otp}. It is valid for 10 minutes. Do not share this code with anyone. - NEWTRONE`
    );

    if (!smsResult.success) {
        logger.error('[WalletDailyOTP] SMS dispatch failed', { userId, error: smsResult.error });
        return {
            success: false,
            statusCode: 500,
            message: 'Failed to send OTP SMS. Please try again.'
        };
    }

    return {
        success: true,
        statusCode: 200,
        message: 'Daily wallet OTP sent to your registered mobile number.',
        data: {
            otp_required: true,
            masked_phone: maskPhone(user.phone),
            expires_in_seconds: OTP_EXPIRY_MINUTES * 60,
            resend_cooldown_seconds: OTP_RESEND_COOLDOWN_SECONDS
        }
    };
};

/**
 * Verify daily wallet OTP and mark today's IST date as verified.
 */
export const verifyWalletDailyOtpService = async (userId, otp, deviceId = null) => {
    const [[row]] = await pool.query(
        `SELECT id, otp_hash, otp_expires_at, otp_attempts,
                (otp_expires_at IS NOT NULL AND otp_expires_at < NOW()) AS is_expired
         FROM wallet_daily_otp
         WHERE user_id = ?
         LIMIT 1`,
        [userId]
    );

    if (!row || !row.otp_hash) {
        return {
            success: false,
            statusCode: 400,
            message: 'No active OTP found. Please request a new OTP.'
        };
    }

    if (row.is_expired) {
        await pool.query(
            'UPDATE wallet_daily_otp SET otp_hash = NULL, otp_expires_at = NULL WHERE user_id = ?',
            [userId]
        );
        return {
            success: false,
            statusCode: 400,
            message: 'OTP has expired. Please request a new OTP.'
        };
    }

    if (Number(row.otp_attempts) >= OTP_MAX_ATTEMPTS) {
        await pool.query(
            'UPDATE wallet_daily_otp SET otp_hash = NULL, otp_expires_at = NULL WHERE user_id = ?',
            [userId]
        );
        return {
            success: false,
            statusCode: 400,
            message: 'Maximum OTP attempts exceeded. Please request a new OTP.'
        };
    }

    const incomingHash = hashOTP(String(otp).trim());
    if (incomingHash !== row.otp_hash) {
        const nextAttempts = Number(row.otp_attempts || 0) + 1;
        if (nextAttempts >= OTP_MAX_ATTEMPTS) {
            await pool.query(
                'UPDATE wallet_daily_otp SET otp_attempts = ?, otp_hash = NULL, otp_expires_at = NULL WHERE user_id = ?',
                [nextAttempts, userId]
            );
            return {
                success: false,
                statusCode: 400,
                message: 'Invalid OTP. Maximum attempts exceeded. Please request a new OTP.'
            };
        }
        await pool.query(
            'UPDATE wallet_daily_otp SET otp_attempts = ? WHERE user_id = ?',
            [nextAttempts, userId]
        );
        const remaining = OTP_MAX_ATTEMPTS - nextAttempts;
        return {
            success: false,
            statusCode: 400,
            message: `Invalid OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
        };
    }

    const todayIST = getCurrentISTDate();
    await pool.query(
        `UPDATE wallet_daily_otp
         SET otp_hash = NULL,
             otp_expires_at = NULL,
             otp_attempts = 0,
             verified_ist_date = ?,
             verified_at = NOW()
         WHERE user_id = ?`,
        [todayIST, userId]
    );

    const cleanDeviceId = normalizeDeviceId(deviceId);
    if (cleanDeviceId) {
        verifiedDeviceCache.set(`${userId}:${cleanDeviceId}`, todayIST);
    }

    return {
        success: true,
        statusCode: 200,
        message: 'Wallet verified for today.',
        data: {
            verified_today: true,
            ist_date: todayIST
        }
    };
};

/**
 * Enforce daily wallet OTP verification during gift card order placement
 * when wallet balance exceeds ₹5,000.
 */
export const assertWalletDailyOtpVerified = async (userId, availBalance, deviceId = null) => {
    if (Number(availBalance) <= WALLET_OTP_BALANCE_THRESHOLD) {
        return;
    }

    const todayIST = getCurrentISTDate();
    const verifiedToday = await isDeviceVerifiedToday(userId, deviceId, todayIST);

    if (!verifiedToday) {
        throw {
            message: 'Daily OTP verification is required to use wallet balance above ₹5,000.',
            code: 'WALLET_DAILY_OTP_REQUIRED',
            statusCode: 403
        };
    }
};
