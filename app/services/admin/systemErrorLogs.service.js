import pool from '../../config/dbConfig.js';

/**
 * List system error logs with pagination, search, filters, and newest-first sorting
 */
export const getSystemErrorLogsService = async (filters = {}) => {
    const page = Math.max(1, parseInt(filters.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(filters.limit, 10) || 20));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];

    if (filters.search) {
        conditions.push('error_message LIKE ?');
        params.push(`%${filters.search}%`);
    }
    if (filters.error_type) {
        conditions.push('error_type = ?');
        params.push(filters.error_type);
    }
    if (filters.module) {
        conditions.push('module = ?');
        params.push(filters.module);
    }
    if (filters.status_code !== undefined && filters.status_code !== null && filters.status_code !== '') {
        conditions.push('status_code = ?');
        params.push(Number(filters.status_code));
    }
    if (filters.user_id !== undefined && filters.user_id !== null && filters.user_id !== '') {
        conditions.push('user_id = ?');
        params.push(Number(filters.user_id));
    }
    if (filters.start_date) {
        conditions.push('created_at >= ?');
        params.push(filters.start_date.length === 10 ? `${filters.start_date} 00:00:00` : filters.start_date);
    }
    if (filters.end_date) {
        conditions.push('created_at <= ?');
        params.push(filters.end_date.length === 10 ? `${filters.end_date} 23:59:59` : filters.end_date);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countSql = `SELECT COUNT(*) AS total FROM system_error_logs ${whereClause}`;
    const dataSql = `
        SELECT id, user_id, error_type, module, error_message, api_url, request_method, status_code, ip_address, created_at
        FROM system_error_logs
        ${whereClause}
        ORDER BY id DESC
        LIMIT ? OFFSET ?
    `;

    const [[countRows], [rows]] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql, [...params, limit, offset])
    ]);

    const total = countRows[0]?.total || 0;
    return {
        success: true,
        statusCode: 200,
        message: 'System error logs fetched successfully',
        data: rows,
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
        }
    };
};

/**
 * Retrieve complete details of a single system error log by ID
 */
export const getSystemErrorLogByIdService = async (id) => {
    const [rows] = await pool.query(
        `SELECT id, user_id, error_type, module, error_message, error_details, api_url, request_method, status_code, ip_address, created_at
         FROM system_error_logs
         WHERE id = ?
         LIMIT 1`,
        [id]
    );

    if (rows.length === 0) {
        return {
            success: false,
            statusCode: 404,
            message: 'Error log not found'
        };
    }

    const log = rows[0];
    let parsedDetails = log.error_details;
    if (typeof log.error_details === 'string') {
        try {
            parsedDetails = JSON.parse(log.error_details);
        } catch {
            parsedDetails = log.error_details;
        }
    }

    return {
        success: true,
        statusCode: 200,
        message: 'System error log fetched successfully',
        data: {
            ...log,
            error_details: parsedDetails
        }
    };
};

/**
 * Retrieve aggregated error statistics
 */
export const getSystemErrorLogsStatsService = async () => {
    const [
        [summaryRows],
        [byModuleRows],
        [byTypeRows],
        [topApisRows]
    ] = await Promise.all([
        pool.query(`
            SELECT
                COUNT(*) AS total_errors,
                SUM(CASE WHEN DATE(created_at) = CURDATE() THEN 1 ELSE 0 END) AS today_errors,
                SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN 1 ELSE 0 END) AS last_7_days_errors
            FROM system_error_logs
        `),
        pool.query(`
            SELECT COALESCE(module, 'unknown') AS module, COUNT(*) AS count
            FROM system_error_logs
            GROUP BY module
            ORDER BY count DESC
        `),
        pool.query(`
            SELECT COALESCE(error_type, 'UNKNOWN') AS error_type, COUNT(*) AS count
            FROM system_error_logs
            GROUP BY error_type
            ORDER BY count DESC
        `),
        pool.query(`
            SELECT api_url, request_method, COUNT(*) AS count, MAX(created_at) AS last_occurred_at
            FROM system_error_logs
            WHERE api_url IS NOT NULL
            GROUP BY api_url, request_method
            ORDER BY count DESC
            LIMIT 10
        `)
    ]);

    const summary = summaryRows[0] || {};
    return {
        success: true,
        statusCode: 200,
        message: 'System error statistics fetched successfully',
        data: {
            total_errors: Number(summary.total_errors || 0),
            today_errors: Number(summary.today_errors || 0),
            last_7_days_errors: Number(summary.last_7_days_errors || 0),
            by_module: byModuleRows,
            by_error_type: byTypeRows,
            most_frequently_failing_apis: topApisRows
        }
    };
};
