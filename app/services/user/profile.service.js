import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { executeQuery } from '../../config/dbConfig.js';
import { normalizePhone } from '../auth/auth.service.js';
import { sendSMS } from '../../helpers/sms.helper.js';
import { sendEmailOTP } from '../../helpers/email.helper.js';
import { sanitizePaginationParams, buildPagination } from '../../helpers/pagination.helper.js';

const contactChangeOtpCache = new Map();

const hashContactOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

const maskEmail = (email = '') => {
    const [local, domain] = String(email).split('@');
    if (!domain) return email;
    const prefix = local.slice(0, 2);
    return `${prefix}${'*'.repeat(Math.max(1, local.length - 2))}@${domain}`;
};

const maskPhone = (phone = '') => {
    const str = String(phone);
    if (str.length <= 4) return str;
    return `${str.slice(0, 3)}****${str.slice(-3)}`;
};

/**
 * Update Profile Service
 */
export const updateProfileService = async (userId, profileData) => {
    const { name, email, dob, profile_image, phone, password } = profileData;

    // Check if user exists (should exist if logged in, but being safe)
    const users = await executeQuery('SELECT id, email, phone FROM user_master WHERE id = ?', [userId]);
    
    if (users.length === 0) {
        return {
            success: false,
            statusCode: 404,
            message: 'User not found'
        };
    }

    const existingUser = users[0];
    const normalizedIncomingEmail = email !== undefined ? (email ? email.toLowerCase().trim() : null) : undefined;
    const normalizedIncomingPhone = phone !== undefined ? (phone ? normalizePhone(phone) : null) : undefined;

    const isEmailChanging = normalizedIncomingEmail !== undefined &&
        normalizedIncomingEmail !== (existingUser.email ? existingUser.email.toLowerCase().trim() : null);
    const isPhoneChanging = normalizedIncomingPhone !== undefined &&
        normalizedIncomingPhone !== (existingUser.phone || null);

    if (isEmailChanging && isPhoneChanging) {
        return {
            success: false,
            statusCode: 400,
            message: 'You cannot update both mobile number and email address at the same time. Please update one at a time.'
        };
    }

    if (isPhoneChanging && existingUser.phone) {
        return {
            success: false,
            statusCode: 400,
            message: 'Mobile number change requires dual OTP verification (existing email and new mobile number).'
        };
    }

    if (isEmailChanging && existingUser.email) {
        return {
            success: false,
            statusCode: 400,
            message: 'Email address change requires dual OTP verification (existing mobile number and new email address).'
        };
    }

    const updateFields = [];
    const updateParams = [];

    // Dynamically build update fields
    if (name !== undefined) {
        updateFields.push('name = ?');
        updateParams.push(name || null);
    }

    if (email !== undefined) {
        const normalizedEmail = email ? email.toLowerCase().trim() : null;
        if (normalizedEmail) {
            // Check uniqueness
            const emailCheck = await executeQuery('SELECT id FROM user_master WHERE email = ? AND id != ?', [normalizedEmail, userId]);
            if (emailCheck.length > 0) {
                return {
                    success: false,
                    statusCode: 400,
                    message: 'Email address already in use'
                };
            }
        }
        updateFields.push('email = ?');
        updateParams.push(normalizedEmail);
    }

    if (phone !== undefined) {
        let normalizedPhone = null;
        if (phone) {
            normalizedPhone = normalizePhone(phone);
            // Check uniqueness
            const phoneCheck = await executeQuery('SELECT id FROM user_master WHERE phone = ? AND id != ?', [normalizedPhone, userId]);
            if (phoneCheck.length > 0) {
                return {
                    success: false,
                    statusCode: 400,
                    message: 'Phone number already in use'
                };
            }
        }
        updateFields.push('phone = ?');
        updateParams.push(normalizedPhone);
    }

    if (password !== undefined) {
        if (!password) {
            return {
                success: false,
                statusCode: 400,
                message: 'Password cannot be empty'
            };
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        updateFields.push('password = ?');
        updateParams.push(hashedPassword);
    }

    if (dob !== undefined) {
        updateFields.push('dob = ?');
        updateParams.push(dob || null);
    }

    if (profile_image !== undefined) {
        updateFields.push('profile_image = ?');
        updateParams.push(profile_image || null);
    }

    if (updateFields.length === 0) {
        return {
            success: false,
            statusCode: 400,
            message: 'No fields to update'
        };
    }

    // Append userId for the WHERE clause
    updateParams.push(userId);

    const updateQuery = `
        UPDATE user_master 
        SET ${updateFields.join(', ')}
        WHERE id = ?
    `;

    await executeQuery(updateQuery, updateParams);

    // Fetch updated user details
    const updatedUsers = await executeQuery(
        'SELECT id, name, email, phone, dob, profile_image, role FROM user_master WHERE id = ?', 
        [userId]
    );

    return {
        success: true,
        statusCode: 200,
        message: 'Profile updated successfully',
        data: updatedUsers[0]
    };
};

/**
 * Request Dual OTPs for changing phone or email in Profile
 */
export const requestContactChangeOtpService = async (userId, { type, newValue }) => {
    const users = await executeQuery('SELECT id, name, email, phone FROM user_master WHERE id = ?', [userId]);
    if (users.length === 0) {
        return { success: false, statusCode: 404, message: 'User not found' };
    }

    const user = users[0];
    const cached = contactChangeOtpCache.get(String(userId));
    if (cached && (Date.now() - cached.createdAt) < 30 * 1000) {
        const waitSec = Math.ceil(30 - (Date.now() - cached.createdAt) / 1000);
        return { success: false, statusCode: 429, message: `Please wait ${waitSec}s before requesting new OTPs.` };
    }

    const existingOtp = String(Math.floor(100000 + Math.random() * 900000));
    const newOtp = String(Math.floor(100000 + Math.random() * 900000));

    if (type === 'phone') {
        if (!user.email) {
            return {
                success: false,
                statusCode: 400,
                message: 'Please add an email address first before changing your mobile number.'
            };
        }

        const cleanDigits = String(newValue).replace(/\D/g, '');
        if (cleanDigits.length < 10) {
            return { success: false, statusCode: 400, message: 'Please enter a valid 10-digit mobile number.' };
        }
        const normalizedNewPhone = normalizePhone(newValue);
        if (normalizedNewPhone === user.phone) {
            return { success: false, statusCode: 400, message: 'New mobile number must be different from your current mobile number.' };
        }

        const phoneCheck = await executeQuery('SELECT id FROM user_master WHERE phone = ? AND id != ?', [normalizedNewPhone, userId]);
        if (phoneCheck.length > 0) {
            return { success: false, statusCode: 400, message: 'Phone number already in use' };
        }

        await Promise.all([
            sendEmailOTP(user.email, existingOtp, 'ShopToSave - Mobile Number Update OTP'),
            sendSMS(normalizedNewPhone, `Your ShopToSave OTP is ${newOtp}. It is valid for 10 minutes. Do not share this code with anyone. - NEWTRONE`)
        ]);

        contactChangeOtpCache.set(String(userId), {
            type: 'phone',
            newValue: normalizedNewPhone,
            existingOtpHash: hashContactOtp(existingOtp),
            newOtpHash: hashContactOtp(newOtp),
            createdAt: Date.now(),
            expiresAt: Date.now() + 5 * 60 * 1000,
            attempts: 0
        });

        return {
            success: true,
            statusCode: 200,
            message: 'OTPs sent to your existing email and new mobile number',
            data: {
                type: 'phone',
                existingTargetMasked: maskEmail(user.email),
                newTargetMasked: maskPhone(normalizedNewPhone)
            }
        };
    }

    if (type === 'email') {
        if (!user.phone) {
            return {
                success: false,
                statusCode: 400,
                message: 'Registered mobile number is required to verify email change.'
            };
        }

        const normalizedNewEmail = String(newValue).toLowerCase().trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedNewEmail)) {
            return { success: false, statusCode: 400, message: 'Please enter a valid email address.' };
        }
        if (user.email && normalizedNewEmail === user.email.toLowerCase().trim()) {
            return { success: false, statusCode: 400, message: 'New email address must be different from your current email.' };
        }

        const emailCheck = await executeQuery('SELECT id FROM user_master WHERE email = ? AND id != ?', [normalizedNewEmail, userId]);
        if (emailCheck.length > 0) {
            return { success: false, statusCode: 400, message: 'Email address already in use' };
        }

        await Promise.all([
            sendSMS(user.phone, `Your ShopToSave OTP is ${existingOtp}. It is valid for 10 minutes. Do not share this code with anyone. - NEWTRONE`),
            sendEmailOTP(normalizedNewEmail, newOtp, 'ShopToSave - Email Address Update OTP')
        ]);

        contactChangeOtpCache.set(String(userId), {
            type: 'email',
            newValue: normalizedNewEmail,
            existingOtpHash: hashContactOtp(existingOtp),
            newOtpHash: hashContactOtp(newOtp),
            createdAt: Date.now(),
            expiresAt: Date.now() + 5 * 60 * 1000,
            attempts: 0
        });

        return {
            success: true,
            statusCode: 200,
            message: 'OTPs sent to your existing mobile number and new email address',
            data: {
                type: 'email',
                existingTargetMasked: maskPhone(user.phone),
                newTargetMasked: maskEmail(normalizedNewEmail)
            }
        };
    }

    return { success: false, statusCode: 400, message: 'Invalid verification type' };
};

/**
 * Verify Dual OTPs and update phone or email in Profile
 */
export const verifyContactChangeOtpService = async (userId, { type, newValue, existingOtp, newOtp }) => {
    const cached = contactChangeOtpCache.get(String(userId));
    if (!cached) {
        return { success: false, statusCode: 400, message: 'No pending verification request found. Please request OTPs again.' };
    }

    if (Date.now() > cached.expiresAt) {
        contactChangeOtpCache.delete(String(userId));
        return { success: false, statusCode: 400, message: 'OTPs have expired. Please request new OTPs.' };
    }

    if (cached.attempts >= 5) {
        contactChangeOtpCache.delete(String(userId));
        return { success: false, statusCode: 429, message: 'Too many invalid attempts. Please request new OTPs.' };
    }

    const normalizedIncoming = type === 'phone'
        ? normalizePhone(newValue)
        : String(newValue).toLowerCase().trim();

    if (cached.type !== type || cached.newValue !== normalizedIncoming) {
        return { success: false, statusCode: 400, message: 'Verification target mismatch. Please request OTPs again.' };
    }

    const existingMatches = hashContactOtp(String(existingOtp).trim()) === cached.existingOtpHash;
    const newMatches = hashContactOtp(String(newOtp).trim()) === cached.newOtpHash;

    if (!existingMatches || !newMatches) {
        cached.attempts += 1;
        if (!existingMatches && !newMatches) {
            return { success: false, statusCode: 400, message: 'Both OTPs are invalid. Please check and try again.' };
        }
        return {
            success: false,
            statusCode: 400,
            message: !existingMatches
                ? (type === 'phone' ? 'Invalid OTP entered for existing email.' : 'Invalid OTP entered for existing mobile number.')
                : (type === 'phone' ? 'Invalid OTP entered for new mobile number.' : 'Invalid OTP entered for new email address.')
        };
    }

    if (type === 'phone') {
        const phoneCheck = await executeQuery('SELECT id FROM user_master WHERE phone = ? AND id != ?', [normalizedIncoming, userId]);
        if (phoneCheck.length > 0) {
            contactChangeOtpCache.delete(String(userId));
            return { success: false, statusCode: 400, message: 'Phone number already in use' };
        }
        await executeQuery('UPDATE user_master SET phone = ? WHERE id = ?', [normalizedIncoming, userId]);
    } else {
        const emailCheck = await executeQuery('SELECT id FROM user_master WHERE email = ? AND id != ?', [normalizedIncoming, userId]);
        if (emailCheck.length > 0) {
            contactChangeOtpCache.delete(String(userId));
            return { success: false, statusCode: 400, message: 'Email address already in use' };
        }
        await executeQuery('UPDATE user_master SET email = ? WHERE id = ?', [normalizedIncoming, userId]);
    }

    contactChangeOtpCache.delete(String(userId));

    const updatedUsers = await executeQuery(
        'SELECT id, name, email, phone, dob, profile_image, role FROM user_master WHERE id = ?',
        [userId]
    );

    return {
        success: true,
        statusCode: 200,
        message: type === 'phone' ? 'Mobile number verified and updated successfully' : 'Email address verified and updated successfully',
        data: updatedUsers[0]
    };
};

let userMasterColumns = null;

const getUserMasterColumns = async () => {
    if (!userMasterColumns) {
        try {
            const cols = await executeQuery('SHOW COLUMNS FROM user_master');
            userMasterColumns = cols.map(c => c.Field);
        } catch (e) {
            userMasterColumns = ['id', 'name', 'email', 'phone', 'dob', 'profile_image', 'is_active'];
        }
    }
    return userMasterColumns;
};

export const listUsersService = async (page, limit) => {
    try {
        const sanitized = sanitizePaginationParams(page, limit);
        const [totalCount, availableCols] = await Promise.all([
            executeQuery('SELECT COUNT(*) AS total FROM user_master WHERE role = 3'),
            getUserMasterColumns()
        ]);
        const total = totalCount[0]?.total || 0;

        const selectFields = [
            'um.id', 
            'um.name', 
            'um.email', 
            'um.phone', 
            'um.dob', 
            'um.profile_image', 
            'um.is_active',
            'COALESCE(uw.balance, 0) AS wallet_balance'
        ];

        if (availableCols.includes('createdAt')) {
            selectFields.push('um.createdAt');
        } else if (availableCols.includes('created_at')) {
            selectFields.push('um.created_at AS createdAt');
        }

        if (availableCols.includes('modifiedAt')) {
            selectFields.push('um.modifiedAt');
        } else if (availableCols.includes('modified_at')) {
            selectFields.push('um.modified_at AS modifiedAt');
        } else if (availableCols.includes('updated_at')) {
            selectFields.push('um.updated_at AS modifiedAt');
        }

        const query = `
            SELECT ${selectFields.join(', ')} 
            FROM user_master um
            LEFT JOIN user_wallet uw ON um.id = uw.user_id
            WHERE um.role = 3 
            ORDER BY um.id DESC 
            LIMIT ? OFFSET ?
        `;

        const users = await executeQuery(query, [sanitized.limit, sanitized.offset]);

        return {
            success: true,
            statusCode: 200,
            message: 'Users retrieved successfully',
            data: users,
            pagination: buildPagination(total, sanitized.page, sanitized.limit)
        };
    } catch (error) {
        return {
            success: false,
            statusCode: 500,
            message: 'Error listing users'
        };
    }
};

/**
 * Get User By ID Service (returns customer details, role = 3)
 */
export const getUserByIdService = async (userId) => {
    try {
        const availableCols = await getUserMasterColumns();
        const selectFields = ['id', 'name', 'email', 'phone', 'dob', 'profile_image', 'is_active'];

        if (availableCols.includes('createdAt')) {
            selectFields.push('createdAt');
        } else if (availableCols.includes('created_at')) {
            selectFields.push('created_at AS createdAt');
        }

        if (availableCols.includes('modifiedAt')) {
            selectFields.push('modifiedAt');
        } else if (availableCols.includes('modified_at')) {
            selectFields.push('modified_at AS modifiedAt');
        } else if (availableCols.includes('updated_at')) {
            selectFields.push('updated_at AS modifiedAt');
        }

        const query = `
            SELECT ${selectFields.join(', ')} 
            FROM user_master 
            WHERE id = ? AND role = 3
        `;

        const users = await executeQuery(query, [userId]);

        if (users.length === 0) {
            return {
                success: false,
                statusCode: 404,
                message: 'User not found'
            };
        }

        return {
            success: true,
            statusCode: 200,
            message: 'User retrieved successfully',
            data: users[0]
        };
    } catch (error) {
        return {
            success: false,
            statusCode: 500,
            message: 'Error retrieving user'
        };
    }
};

/**
 * Delete Profile Service
 */
export const deleteProfileService = async (userId) => {
    try {
        // Check if user exists
        const users = await executeQuery('SELECT id FROM user_master WHERE id = ?', [userId]);
        if (users.length === 0) {
            return {
                success: false,
                statusCode: 404,
                message: 'User not found'
            };
        }

        // Delete user (associated sessions are cascade deleted via foreign key constraint)
        await executeQuery('DELETE FROM user_master WHERE id = ?', [userId]);

        return {
            success: true,
            statusCode: 200,
            message: 'User profile deleted successfully'
        };
    } catch (error) {
        return {
            success: false,
            statusCode: 500,
            message: 'Error deleting user profile'
        };
    }
};

/**
 * Update User Status Service (Admin/Sub-Admin operation)
 */
export const updateUserStatusService = async (targetUserId, isActiveVal) => {
    try {
        const isActive = (isActiveVal === true || isActiveVal === 'true' || isActiveVal === 1 || isActiveVal === '1') ? 1 : 0;

        // Check if user exists
        const users = await executeQuery('SELECT id FROM user_master WHERE id = ?', [targetUserId]);
        if (users.length === 0) {
            return {
                success: false,
                statusCode: 404,
                message: 'User not found'
            };
        }

        // Update status
        await executeQuery('UPDATE user_master SET is_active = ? WHERE id = ?', [isActive, targetUserId]);

        // If inactive, delete all active sessions for the user to force log them out
        if (isActive === 0) {
            await executeQuery('DELETE FROM session_master WHERE user_id = ?', [targetUserId]);
        }

        return {
            success: true,
            statusCode: 200,
            message: `User status updated successfully to ${isActive === 1 ? 'Active' : 'Inactive'}`,
            data: {
                id: parseInt(targetUserId),
                is_active: isActive
            }
        };
    } catch (error) {
        return {
            success: false,
            statusCode: 500,
            message: 'Error updating user status'
        };
    }
};
