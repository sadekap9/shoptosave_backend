import pool from '../../config/dbConfig.js';

const SOCIAL_CONFIG_KEYS = {
    facebook: 'facebook',
    twitter: 'twitter',
    instagram: 'instagram',
    youtube: 'youtube',
    linkedin: 'linkedin',
    telegram: 'telegram',
    phone: 'phone',
    email: 'email',
    website: 'website'
};

export const getSocialLinksService = async () => {
    const keys = Object.values(SOCIAL_CONFIG_KEYS);
    const [rows] = await pool.query(
        'SELECT config_key, config_value FROM app_config WHERE config_key IN (?)',
        [keys]
    );

    const map = {};
    for (const row of rows) {
        map[row.config_key] = row.config_value || '';
    }

    return {
        success: true,
        statusCode: 200,
        message: 'Social media links fetched successfully',
        data: {
            facebook: map[SOCIAL_CONFIG_KEYS.facebook] || '',
            twitter: map[SOCIAL_CONFIG_KEYS.twitter] || '',
            instagram: map[SOCIAL_CONFIG_KEYS.instagram] || '',
            youtube: map[SOCIAL_CONFIG_KEYS.youtube] || '',
            linkedin: map[SOCIAL_CONFIG_KEYS.linkedin] || '',
            telegram: map[SOCIAL_CONFIG_KEYS.telegram] || '',
            phone: map[SOCIAL_CONFIG_KEYS.phone] || '',
            email: map[SOCIAL_CONFIG_KEYS.email] || '',
            website: map[SOCIAL_CONFIG_KEYS.website] || ''
        }
    };
};

export const updateSocialLinksService = async (payload = {}) => {
    const entries = Object.entries(SOCIAL_CONFIG_KEYS);

    await Promise.all(
        entries.map(([field, configKey]) => {
            if (payload[field] === undefined) return Promise.resolve();
            const val = payload[field] ? String(payload[field]).trim() : '';
            return pool.query(
                `INSERT INTO app_config (config_key, config_value, description)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
                [configKey, val, `Social media URL for ${field}`]
            );
        })
    );

    return await getSocialLinksService();
};
