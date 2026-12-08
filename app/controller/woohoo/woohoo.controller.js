import * as woohooService from '../../services/woohoo/woohoo.service.js';
import { getWoohooToken } from '../../services/categories/woohooAuth.service.js';
import { saveCategoriesToDB, getCategoriesFromDB } from '../../services/categories/categories.service.js';
import { saveProductsToDB, findExistingSyncedProductBySku } from '../../services/products/products.service.js';
import pool from '../../config/dbConfig.js';
import logger from '../../utils/logger.js';
import { sanitizePaginationParams, buildPagination } from '../../helpers/pagination.helper.js';

// Helper to extract Woohoo token from Authorization header or fallback to system token
const extractToken = async (req) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        // If it's not an internal Shop2Save JWT (3 parts separated by dots), treat as Woohoo token
        if (token && token.split('.').length !== 3) {
            return token;
        }
    }
    return await getWoohooToken();
};

// ─── AUTHENTICATION ────────────────────────────────────────────────────────────

/**
 * POST /api/v1/woohoo/auth/generate-code
 * Generate Authorization Code from Woohoo (Step 1 of OAuth2)
 */
export const generateAuthCode = async (req, res) => {
    try {
        const result = await woohooService.generateAuthorizationCode();

        // Store authorizationCode in the database
        const authorizationCode = result.authorizationCode;
        if (authorizationCode) {
            await pool.query(
                `INSERT INTO app_config (config_key, config_value, description)
                 VALUES ('woohoo_auth_code', ?, 'Woohoo OAuth2 Authorization Code')
                 ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
                [authorizationCode]
            );
            logger.info('Woohoo authorization code stored in app_config table');
        }

        return res.status(200).json({
            success: true,
            message: 'Authorization code generated successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in generateAuthCode', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to generate authorization code',
            result: error.response?.data || {},
        });
    }
};

/**
 * POST /api/v1/woohoo/auth/generate-token
 * Generate Bearer Token from Woohoo (Step 2 of OAuth2)
 * Body: { authorizationCode }
 */
export const generateBearerToken = async (req, res) => {
    try {
        const { authorizationCode } = req.body;
        if (!authorizationCode) {
            return res.status(400).json({
                success: false,
                message: 'authorizationCode is required',
                result: {},
            });
        }

        const result = await woohooService.generateBearerToken(authorizationCode);

        // Store bearerToken in the database
        const token = result.access_token || result.token;
        if (token) {
            await pool.query(
                `INSERT INTO app_config (config_key, config_value, description)
                 VALUES ('woohoo_access_token', ?, 'Woohoo OAuth2 Access Token')
                 ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
                [token]
            );

            // Handle expiry
            let expiryTime;
            if (result.expires_in) {
                expiryTime = new Date(Date.now() + parseInt(result.expires_in, 10) * 1000).toISOString();
            } else if (result.expiresAt) {
                expiryTime = new Date(result.expiresAt).toISOString();
            } else if (result.expires_at) {
                expiryTime = new Date(result.expires_at).toISOString();
            } else {
                expiryTime = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
            }

            await pool.query(
                `INSERT INTO app_config (config_key, config_value, description)
                 VALUES ('woohoo_token_expires_at', ?, 'Woohoo OAuth2 Access Token Expiry Time')
                 ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
                [expiryTime]
            );

            logger.info('Woohoo bearer token and expiry stored in app_config table');
        }

        return res.status(200).json({
            success: true,
            message: 'Bearer token generated successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in generateBearerToken', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to generate bearer token',
            result: error.response?.data || {},
        });
    }
};

// ─── CATALOG ──────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/woohoo/catalog/categories
 * Get all gift card categories from Woohoo
 * Header: Authorization: Bearer <token>
 */
export const getCategories = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const result = await woohooService.getWoohooCategories(bearerToken);

        // Save categories to database in the background (fire-and-forget)
        if (result) {
            const categoriesToSync = Array.isArray(result) ? result : [result];
            saveCategoriesToDB(categoriesToSync)
                .then(() => logger.info(`Successfully stored fetched categories to database (background)`))
                .catch(err => logger.error('Category sync failed (background)', { error: err.message }));
        }

        return res.status(200).json({
            success: true,
            message: 'Categories fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getCategories (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to fetch categories',
            result: error.response?.data || {},
        });
    }
};

/**
 * GET /api/v1/woohoo/catalog/db-categories or /api/v1/woohoo/catalog/categories/db
 * Get all gift card categories from local database (does not query Woohoo)
 */
export const getDBCategories = async (req, res) => {
    try {
        const categories = await getCategoriesFromDB();
        return res.status(200).json({
            success: true,
            message: 'Categories fetched from database successfully',
            result: categories,
        });
    } catch (error) {
        logger.error('Error in getDBCategories (woohoo)', { error: error.message, stack: error.stack });
        return res.status(500).json({
            success: false,
            message: 'Failed to fetch categories from database',
            result: {},
        });
    }
};

/**
 * GET /api/v1/woohoo/catalog/categories/:categoryId/products
 * Get products in a category from Woohoo
 */
export const getProductsByCategory = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { categoryId } = req.params;
        const { offset, limit } = req.query;
        const result = await woohooService.getWoohooProductsByCategory(bearerToken, categoryId, offset, limit);

        return res.status(200).json({
            success: true,
            message: 'Products fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getProductsByCategory (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to fetch products',
            result: error.response?.data || {},
        });
    }
};

/**
 * GET /api/v1/woohoo/catalog/products/:sku
 * Get a single product by SKU from Woohoo
 */
export const getProduct = async (req, res) => {
    try {
        const { sku } = req.params;
        if (req.query.force !== 'true') {
            const existingProduct = await findExistingSyncedProductBySku(sku);
            if (existingProduct) {
                return res.status(409).json({
                    success: false,
                    alreadyExists: true,
                    message: `SKU "${existingProduct.sku}" is already synced`,
                    result: existingProduct,
                });
            }
        }

        const bearerToken = await extractToken(req);
        const result = await woohooService.getWoohooProduct(bearerToken, sku);

        // Auto-save/sync fetched product details in woohoo_products table (background)
        if (result) {
            (async () => {
                let woohooCategoryId = null;
                if (result.category_id) {
                    woohooCategoryId = result.category_id;
                } else if (result.categories && result.categories.length > 0) {
                    const firstCat = result.categories[0];
                    woohooCategoryId = (firstCat && typeof firstCat === 'object') ? firstCat.id : firstCat;
                }

                let categoryId = null;
                if (woohooCategoryId) {
                    const [[cat]] = await pool.query('SELECT id FROM woohoo_categories WHERE woohoo_category_id = ?', [woohooCategoryId]);
                    if (cat) {
                        categoryId = cat.id;
                    } else {
                        const [insCat] = await pool.query(
                            'INSERT INTO woohoo_categories (woohoo_category_id, name, is_active) VALUES (?, ?, 1)',
                            [woohooCategoryId, `Category ${woohooCategoryId}`]
                        );
                        categoryId = insCat.insertId;
                    }
                } else {
                    // Find or insert default category
                    const [[stubCat]] = await pool.query("SELECT id FROM woohoo_categories LIMIT 1");
                    if (stubCat) {
                        categoryId = stubCat.id;
                    } else {
                        const [insCat] = await pool.query(
                            "INSERT INTO woohoo_categories (woohoo_category_id, name, is_active) VALUES ('default-cat', 'Default Category', 1)"
                        );
                        categoryId = insCat.insertId;
                    }
                }

                await saveProductsToDB([result], categoryId);
                logger.info(`Auto-saved single fetched product SKU: ${sku} to DB (Category ID: ${categoryId}) (background)`);
            })().catch(err => {
                logger.error(`Product sync failed (background) for SKU: ${sku}`, { error: err.message });
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Product fetched and synced successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getProduct (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to fetch product',
            result: error.response?.data || {},
        });
    }
};

// ─── ORDERS ───────────────────────────────────────────────────────────────────

/**
 * POST /api/v1/woohoo/orders
 * Place a new order on Woohoo
 * Body: { address, payments, refno, syncOnly, deliveryMode, products }
 */
import { persistExternalOrder } from '../../services/orders/orders.service.js';

export const placeOrder = async (req, res) => {
    const body = req.body || {};
    const refno = body.refno;
    const products = body.products || [];
    const sku = products[0]?.sku;
    const qty = products[0]?.qty;
    const price = products[0]?.price;
    const payments = body.payments || [];
    const paymentAmount = payments.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
    const syncOnly = body.syncOnly ?? body.sync_only;
    const deliveryMode = body.deliveryMode;

    logger.info('[Woohoo Controller] Placing order request:', {
        refno,
        sku,
        qty,
        price,
        paymentAmount,
        syncOnly,
        deliveryMode
    });

    try {
        const bearerToken = await extractToken(req);

        // Safely try to resolve userId from Bearer token if it is a JWT
        let userId = 1;
        try {
            const jwt = (await import('jsonwebtoken')).default;
            const decoded = jwt.verify(bearerToken, process.env.JWT_SECRET);
            userId = decoded.id;
        } catch (jwtErr) {
            // Default to user ID 1 or the first user in DB if token is a downstream/partner token
            try {
                const [[firstUser]] = await pool.query('SELECT id FROM user_master ORDER BY id ASC LIMIT 1');
                if (firstUser) userId = firstUser.id;
            } catch (dbErr) {
                logger.warn('Failed to query user_master for default userId', { error: dbErr.message });
            }
        }

        const result = await woohooService.placeWoohooOrder(bearerToken, body);

        // Persist external order if downstream placement succeeded
        await persistExternalOrder(userId, body, result);

        logger.info('[Woohoo Controller] Order successfully placed and persisted:', {
            refno,
            sku,
            qty,
            price,
            resultCode: result.code,
            resultMessage: result.message
        });
        return res.status(200).json(result);
    } catch (error) {
        const errorData = error.response?.data;
        const errorStatus = error.response?.status || 500;
        
        logger.error('[Woohoo Controller] Order failed downstream:', {
            refno,
            sku,
            qty,
            price,
            paymentAmount,
            syncOnly,
            deliveryMode,
            errorMsg: error.message,
            statusCode: errorStatus,
            errorDetails: errorData
        });

        if (error.response) {
            return res.status(errorStatus).json(errorData);
        }
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to place order',
            result: {},
        });
    }
};

/**
 * GET /api/v1/woohoo/orders/:orderId/status
 * Get order status from Woohoo
 */
export const getOrderStatus = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { orderId } = req.params;
        const result = await woohooService.getWoohooOrderStatus(bearerToken, orderId);
        return res.status(200).json({
            success: true,
            message: 'Order status fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getOrderStatus (woohoo)', { error: error.response?.data || error.message });
        if (error.response) {
            return res.status(error.response.status).json(error.response.data);
        }
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch order status',
            result: {},
        });
    }
};

/**
 * GET /api/v1/woohoo/orders/:orderId/cards
 * Get activated cards for an order
 * Query: ?offset=0&limit=10
 */
export const getActivatedCards = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { orderId } = req.params;
        const { offset = 0, limit = 10 } = req.query;
        const result = await woohooService.getActivatedCards(bearerToken, orderId, offset, limit);
        return res.status(200).json({
            success: true,
            message: 'Activated cards fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getActivatedCards (woohoo)', { error: error.response?.data || error.message });
        if (error.response) {
            return res.status(error.response.status).json(error.response.data);
        }
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch activated cards',
            result: {},
        });
    }
};

/**
 * GET /api/v1/woohoo/orders/:orderId
 * Get full order details from Woohoo
 */
export const getOrderDetails = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { orderId } = req.params;
        const result = await woohooService.getWoohooOrderDetails(bearerToken, orderId);
        return res.status(200).json({
            success: true,
            message: 'Order details fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getOrderDetails (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to fetch order details',
            result: error.response?.data || {},
        });
    }
};

// ─── CARD BALANCE ─────────────────────────────────────────────────────────────

/**
 * POST /api/v1/woohoo/balance
 * Check gift card balance
 * Body: { cardNumber }
 */
export const getCardBalance = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { cardNumber } = req.body;
        if (!cardNumber) {
            return res.status(400).json({ success: false, message: 'cardNumber is required', result: {} });
        }
        const result = await woohooService.getWoohooCardBalance(bearerToken, cardNumber);
        return res.status(200).json({
            success: true,
            message: 'Card balance fetched successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in getCardBalance (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to fetch card balance',
            result: error.response?.data || {},
        });
    }
};

// ─── RESEND ───────────────────────────────────────────────────────────────────

/**
 * POST /api/v1/woohoo/orders/:orderId/resend
 * Resend gift cards for an order
 * Body: { cards: [{ id, name, telephone, email }] }
 */
export const resendCards = async (req, res) => {
    try {
        const bearerToken = await extractToken(req);
        const { orderId } = req.params;
        const { cards } = req.body;
        if (!cards || !Array.isArray(cards) || cards.length === 0) {
            return res.status(400).json({ success: false, message: 'cards array is required', result: {} });
        }
        const result = await woohooService.resendWoohooCards(bearerToken, orderId, cards);
        return res.status(200).json({
            success: true,
            message: 'Cards resent successfully',
            result,
        });
    } catch (error) {
        logger.error('Error in resendCards (woohoo)', { error: error.response?.data || error.message });
        return res.status(error.response?.status || 500).json({
            success: false,
            message: error.response?.data?.message || 'Failed to resend cards',
            result: error.response?.data || {},
        });
    }
};

/**
 * GET /api/v1/woohoo/products
 * Get list of synced Woohoo products for dropdown selection (only id, name, sku)
 */
export const getSyncedProductsList = async (req, res) => {
    try {
        const { page, limit } = req.query;
        const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM woohoo_products WHERE status = 1');
        const sanitized = sanitizePaginationParams(page, limit, 20);

        const [products] = await pool.query(
            'SELECT id, product_name AS name, sku FROM woohoo_products WHERE status = 1 ORDER BY product_name ASC LIMIT ? OFFSET ?',
            [sanitized.limit, sanitized.offset]
        );

        return res.status(200).json({
            success: true,
            errors: [],
            result: {
                message: 'Synced products fetched successfully',
                data: products,
                pagination: buildPagination(total, sanitized.page, sanitized.limit)
            }
        });
    } catch (error) {
        logger.error('Error in getSyncedProductsList', { error: error.message, stack: error.stack });
        return res.status(500).json({
            success: false,
            errors: [{ message: 'Internal server error' }],
            result: {}
        });
    }
};

/**
 * GET /api/v1/woohoo/products/sku/:sku
 * Get complete details of a synced Woohoo product by SKU
 */
export const getSyncedProductBySku = async (req, res) => {
    try {
        const { sku } = req.params;
        const [[product]] = await pool.query(
            'SELECT * FROM woohoo_products WHERE sku = ?',
            [sku]
        );

        if (!product) {
            return res.status(404).json({
                success: false,
                errors: [{ message: 'Woohoo product not found' }],
                result: {}
            });
        }

        return res.status(200).json({
            success: true,
            errors: [],
            result: {
                message: 'Synced product details fetched successfully',
                data: product
            }
        });
    } catch (error) {
        logger.error('Error in getSyncedProductBySku', { error: error.message, stack: error.stack });
        return res.status(500).json({
            success: false,
            errors: [{ message: 'Internal server error' }],
            result: {}
        });
    }
};

/**
 * GET /api/v1/woohoo/products/:id
 * Get complete details of a synced Woohoo product by ID
 */
export const getSyncedProductDetails = async (req, res) => {
    try {
        const { id } = req.params;
        const [[product]] = await pool.query(
            'SELECT * FROM woohoo_products WHERE id = ?',
            [id]
        );

        if (!product) {
            return res.status(404).json({
                success: false,
                errors: [{ message: 'Woohoo product not found' }],
                result: {}
            });
        }

        return res.status(200).json({
            success: true,
            errors: [],
            result: {
                message: 'Synced product details fetched successfully',
                data: product
            }
        });
    } catch (error) {
        logger.error('Error in getSyncedProductDetails', { error: error.message, stack: error.stack });
        return res.status(500).json({
            success: false,
            errors: [{ message: 'Internal server error' }],
            result: {}
        });
    }
};
