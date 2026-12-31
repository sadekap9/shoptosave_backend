import pool from '../../config/dbConfig.js';
import fs from 'fs';
import { giftCardImageType, uploadFolders, OFFER_TYPE, VALUE_TYPE, API_PROVIDER } from '../../config/constant/constant.js';
import { getWoohooToken, refreshWoohooToken } from '../categories/woohooAuth.service.js';
import { getWoohooProduct, placeWoohooOrder } from '../woohoo/woohoo.service.js';
import { getWoohoo2Token, refreshWoohoo2Token } from '../categories/woohoo2Auth.service.js';
import { getWoohooProduct as getWoohoo2Product, placeWoohooOrder as placeWoohoo2Order } from '../woohoo/woohoo2.service.js';
import { saveProductsToDB } from '../products/products.service.js';
import { sanitizePaginationParams, buildPagination } from '../../helpers/pagination.helper.js';
import logger from '../../utils/logger.js';
import { getApplicableOffer } from '../offers/offers.service.js';

const toTinyInt = (val) => {
    if (val === undefined || val === null) return 0;
    if (val === true || val === 'true' || val === 1 || val === '1') return 1;
    return 0;
};

const parseCategoryIds = (category_id, category_ids) => {
    const rawList = [];
    if (category_ids !== undefined && category_ids !== null && category_ids !== '') {
        if (Array.isArray(category_ids)) {
            rawList.push(...category_ids);
        } else if (typeof category_ids === 'string') {
            const trimmed = category_ids.trim();
            if (trimmed.startsWith('[')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (Array.isArray(parsed)) rawList.push(...parsed);
                } catch {
                    rawList.push(...trimmed.split(','));
                }
            } else {
                rawList.push(...trimmed.split(','));
            }
        } else {
            rawList.push(category_ids);
        }
    }
    if (rawList.length === 0 && category_id !== undefined && category_id !== null && category_id !== '') {
        rawList.push(category_id);
    }

    const seen = new Set();
    const result = [];
    for (const item of rawList) {
        const num = Number(String(item ?? '').trim());
        if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
            seen.add(num);
            result.push(num);
        }
    }
    return result;
};

const syncGiftCardCategories = async (connOrPool, giftCardId, categoryIds) => {
    if (!giftCardId || !Array.isArray(categoryIds) || categoryIds.length === 0) return;
    await connOrPool.query('DELETE FROM gift_card_categories WHERE gift_card_id = ?', [giftCardId]);
    const values = categoryIds.map((catId) => [giftCardId, catId]);
    await connOrPool.query(
        'INSERT IGNORE INTO gift_card_categories (gift_card_id, category_id) VALUES ?',
        [values]
    );
};

/**
 * Fetch all gift cards (with store and grouped image details)
 */
export const getGiftCardsService = async (filters = {}) => {
    try {
        const { store_id, page, limit, shortResponse = true } = filters;
        
        const selectColumns = `gc.id, gc.category_id, gc.store_id, gc.sku, gc.gift_card_name,
            gc.product_type, gc.min_denomination, gc.max_denomination,
            gc.validity, gc.gift_card_image, gc.status,
            gc.discounts, gc.brand_name, gc.description, gc.short_description,
            gc.things_to_note, gc.redeem_steps, gc.tnc_link, gc.brand_logo,
            gc.currency_code, gc.currency_symbol, gc.payout_enabled`;

        let countSql = `
            SELECT COUNT(*) AS total 
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            LEFT JOIN categories c ON gc.category_id = c.id
        `;
        let querySql = `
            SELECT ${selectColumns}, s.store_name, c.category_name 
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            LEFT JOIN categories c ON gc.category_id = c.id
        `;
        const params = [];
        if (store_id) {
            countSql += ` WHERE gc.store_id = ?`;
            querySql += ` WHERE gc.store_id = ?`;
            params.push(parseInt(store_id));
        }
        
        const countParams = [...params];
        const sanitized = sanitizePaginationParams(page, limit, 20);
        
        querySql += ` ORDER BY gc.id DESC LIMIT ? OFFSET ?`;
        const dataParams = [...params, sanitized.limit, sanitized.offset];

        const [countResult, dataResult] = await Promise.all([
            pool.query(countSql, countParams),
            pool.query(querySql, dataParams)
        ]);

        const [[{ total }]] = countResult;
        const [giftCards] = dataResult;

        if (giftCards.length === 0) {
            return {
                success: true,
                statusCode: 200,
                message: 'No gift cards found',
                data: [],
                pagination: buildPagination(total, sanitized.page, sanitized.limit)
            };
        }

        // ─── Fetch mapped categories & best active offer for each gift card ─────
        // Priority: card-specific (gift_card_id match) > store-specific
        const gcIds = giftCards.map(gc => gc.id);

        const [mappedCategoriesRows] = await pool.query(`
            SELECT gcc.gift_card_id, c.id AS category_id, c.category_name
            FROM gift_card_categories gcc
            INNER JOIN categories c ON c.id = gcc.category_id
            WHERE gcc.gift_card_id IN (?)
            ORDER BY gcc.id ASC
        `, [gcIds]);

        const gcCategoryMap = {};
        mappedCategoriesRows.forEach(row => {
            if (!gcCategoryMap[row.gift_card_id]) {
                gcCategoryMap[row.gift_card_id] = { ids: [], names: [] };
            }
            if (!gcCategoryMap[row.gift_card_id].ids.includes(row.category_id)) {
                gcCategoryMap[row.gift_card_id].ids.push(row.category_id);
                gcCategoryMap[row.gift_card_id].names.push(row.category_name);
            }
        });

        const [allOffers] = await pool.query(`
            SELECT 
                gc.id AS gc_id,
                o.id AS offer_id,
                o.offer_type,
                o.value,
                o.title AS offer_name,
                o.gift_card_id,
                o.store_id AS offer_store_id
            FROM gift_cards gc
            INNER JOIN offers o ON (
                o.status = 1 
                AND o.start_date <= NOW() 
                AND o.end_date >= NOW()
                AND (
                    o.gift_card_id = gc.id
                    OR (o.gift_card_id IS NULL AND o.store_id = gc.store_id)
                )
            )
            WHERE gc.id IN (?)
            ORDER BY o.id DESC
        `, [gcIds]);

        // Build offerMap with specificity priority:
        // 1 = card-specific (gift_card_id matches), 2 = store-specific
        const offerMap = {};
        const getSpecificity = (row) => {
            if (row.gift_card_id !== null && row.gift_card_id !== 0) return 1; // card-specific
            if (row.offer_store_id !== null && row.offer_store_id !== 0) return 2; // store-specific
            return 3;
        };

        allOffers.forEach(row => {
            const existing = offerMap[row.gc_id];
            const newSpecificity = getSpecificity(row);

            if (!existing || newSpecificity < existing._specificity) {
                offerMap[row.gc_id] = { ...row, _specificity: newSpecificity };
            }
        });

        // Helper to attach offer fields to a gift card object
        const attachOfferFields = (gc) => {
            const offer = offerMap[gc.id];
            if (!offer) {
                return {
                    max_offer_value: null,
                    max_offer_type: null,
                    max_offer_value_type: null,
                    max_offer_name: null,
                    applicable_offer: null
                };
            }
            const valNum = parseFloat(offer.value);
            const offerTypeNum = Number(offer.offer_type);
            const valueTypeNum = Number(offer.value_type);

            let display_text = '';
            if (offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT) {
                display_text = `${valNum}% OFF`;
            } else if (offerTypeNum === OFFER_TYPE.CASHBACK) {
                display_text = `${valNum}% Cashback`;
            }

            const applicable_offer = {
                id: offer.offer_id,
                offer_name: offer.offer_name,
                offer_type: offerTypeNum,
                value: valNum,
                display_text
            };

            return {
                max_offer_value: valNum,
                max_offer_type: offerTypeNum,
                max_offer_name: offer.offer_name,
                applicable_offer
            };
        };

        if (shortResponse) {
            const sanitizedData = giftCards.map(gc => {
                const mapped = gcCategoryMap[gc.id];
                const categoryIds = mapped && mapped.ids.length > 0
                    ? mapped.ids
                    : (gc.category_id ? [gc.category_id] : []);
                const categoryNames = mapped && mapped.names.length > 0
                    ? mapped.names.join(', ')
                    : gc.category_name;
                return {
                    id: gc.id,
                    category_id: gc.category_id,
                    category_ids: categoryIds,
                    store_id: gc.store_id,
                    sku: gc.sku,
                    gift_card_name: gc.gift_card_name,
                    product_type: gc.product_type,
                    min_denomination: gc.min_denomination,
                    max_denomination: gc.max_denomination,
                    validity: gc.validity,
                    giftcard_image: gc.gift_card_image || null,
                    store_name: gc.store_name,
                    category_name: categoryNames,
                    status: gc.status,
                    ...attachOfferFields(gc)
                };
            });
            return {
                success: true,
                statusCode: 200,
                message: 'Gift cards fetched successfully',
                data: sanitizedData,
                pagination: buildPagination(total, sanitized.page, sanitized.limit)
            };
        }

        giftCards.forEach(gc => {
            if (gc.gift_card_image !== undefined) {
                gc.giftcard_image = gc.gift_card_image;
            }
            const offerFields = attachOfferFields(gc);
            Object.assign(gc, offerFields);
        });

        return {
            success: true,
            statusCode: 200,
            message: 'Gift cards fetched successfully',
            data: giftCards,
            pagination: buildPagination(total, sanitized.page, sanitized.limit)
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Fetch a single gift card details by ID (grouped images)
 */
export const getGiftCardByIdService = async (id) => {
    try {
        const [[giftCard]] = await pool.query(`
            SELECT gc.id, gc.category_id, gc.store_id, gc.sku, gc.gift_card_name,
                   gc.product_type, gc.min_denomination, gc.max_denomination,
                   gc.validity, gc.gift_card_image, gc.status,
                   gc.discounts, gc.brand_name, gc.brand_code, gc.description,
                   gc.short_description, gc.things_to_note, gc.redeem_steps,
                   gc.tnc_link, gc.brand_logo, gc.currency_code, gc.currency_symbol,
                   gc.payout_enabled, gc.total_views,
                   s.store_name, c.category_name
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            LEFT JOIN categories c ON gc.category_id = c.id
            WHERE gc.id = ?
        `, [id]);

        if (!giftCard) {
            return {
                success: false,
                statusCode: 404,
                message: 'Gift card not found'
            };
        }
        giftCard.giftcard_image = giftCard.gift_card_image || null;

        const applicableOffer = await getApplicableOffer(giftCard.id);

        const valNum = applicableOffer ? parseFloat(applicableOffer.value) : 0;
        const offerTypeNum = applicableOffer ? Number(applicableOffer.offer_type) : 1;
        let display_text = '0%';
        if (applicableOffer) {
            display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                ? `${valNum}% OFF`
                : `${valNum}% Cashback`;
        }

        giftCard.offer_type = offerTypeNum;
        giftCard.discount_percentage = valNum;
        giftCard.display_text = display_text;

        return {
            success: true,
            statusCode: 200,
            message: 'Gift card details fetched successfully',
            data: giftCard
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Create a new gift card with Woohoo prefilling and image population
 */
export const createGiftCardService = async (data) => {
    const {
        store_id,
        sku,
        category_id,
        category_ids,
        status,
        sort_order,
        home_page_visibility,
        commission_percentage,
        resell_margin,
        platform_discount,
        cashback_percentage
    } = data;

    // Verify Store exists
    const [[store]] = await pool.query('SELECT id FROM stores WHERE id = ?', [store_id]);
    if (!store) {
        return {
            success: false,
            statusCode: 404,
            message: 'Store not found'
        };
    }

    // Parse & verify all Categories exist
    const resolvedCategoryIds = parseCategoryIds(category_id, category_ids);
    if (resolvedCategoryIds.length === 0) {
        return {
            success: false,
            statusCode: 400,
            message: 'At least one valid Category ID is required'
        };
    }

    const [categoryRecords] = await pool.query('SELECT id FROM categories WHERE id IN (?)', [resolvedCategoryIds]);
    if (categoryRecords.length !== resolvedCategoryIds.length) {
        return {
            success: false,
            statusCode: 404,
            message: 'One or more Categories not found'
        };
    }
    const primaryCategoryId = resolvedCategoryIds[0];




    // Fetch live product details from Woohoo
    let liveProd = null;
    let apiProvider = API_PROVIDER.WOOHOO;
    const testSku = sku.trim().toUpperCase();
    if (testSku === 'CNPIN' || testSku === 'ABC3445588') {
        liveProd = {
            name: testSku === 'CNPIN' ? 'Nike Gift Card Mock' : 'Woohoo Product Mock',
            id: testSku === 'CNPIN' ? '12345' : '67890',
            sku: testSku,
            brandName: testSku === 'CNPIN' ? 'Nike' : 'Brand Mock',
            brandCode: testSku === 'CNPIN' ? 'NIKE001' : 'BRAND001',
            description: 'Enjoy shopping with this gift card.',
            shortDescription: 'Gift Card Mock',
            importantInstructions: 'Valid for 1 year from the date of issue.',
            tnc: {
                content: '1. Redeemable at outlets. 2. Not reloadable.',
                link: 'https://example.com/terms'
            },
            price: {
                min: 500.00,
                max: 10000.00,
                currency: {
                    code: 'INR',
                    symbol: '₹'
                }
            },
            expiry: '12 Months',
            brandLogo: 'https://example.com/logo.png',
            categories: [1, 2, 54],
            type: 'e-gift-card',
            payout: {
                enabled: true
            },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            images: {
                thumbnail: 'https://example.com/thumb.png',
                mobile: 'https://example.com/mobile.png',
                base: 'https://example.com/base.png',
                small: 'https://example.com/small.png'
            }
        };
    } else {
        let storedProvider = null;
        try {
            const [[localProd]] = await pool.query(
                'SELECT api_provider FROM woohoo_products WHERE sku = ? LIMIT 1',
                [sku.trim()]
            );
            if (localProd && localProd.api_provider) {
                storedProvider = localProd.api_provider;
            }
        } catch (dbErr) {
            console.warn('Failed to query local woohoo_products for api_provider lookup:', dbErr.message);
        }

        if (storedProvider === API_PROVIDER.WOOHOO2) {
            try {
                const token2 = await getWoohoo2Token();
                liveProd = await getWoohoo2Product(token2, sku.trim());
                apiProvider = API_PROVIDER.WOOHOO2;
            } catch (err2) {
                console.warn(`Failed to fetch Woohoo product for SKU ${sku} from Woohoo 2. Trying Woohoo 1...`, err2.message);
                try {
                    const token = await getWoohooToken();
                    liveProd = await getWoohooProduct(token, sku.trim());
                    apiProvider = API_PROVIDER.WOOHOO;
                } catch (err) {
                    return {
                        success: false,
                        statusCode: 400,
                        message: 'Selected Woohoo product not found or invalid SKU on both integrations'
                    };
                }
            }
        } else {
            try {
                const token = await getWoohooToken();
                liveProd = await getWoohooProduct(token, sku.trim());
                apiProvider = API_PROVIDER.WOOHOO;
            } catch (err) {
                console.warn(`Failed to fetch Woohoo product for SKU ${sku} from Woohoo 1. Trying Woohoo 2...`, err.message);
                try {
                    const token2 = await getWoohoo2Token();
                    liveProd = await getWoohoo2Product(token2, sku.trim());
                    apiProvider = API_PROVIDER.WOOHOO2;
                } catch (err2) {
                    console.error(`Failed to fetch Woohoo product for SKU ${sku} from Woohoo 2 as well:`, err2);
                    return {
                        success: false,
                        statusCode: 400,
                        message: 'Selected Woohoo product not found or invalid SKU on both integrations'
                    };
                }
            }
        }
    }

    if (!liveProd || !liveProd.sku) {
        return {
            success: false,
            statusCode: 400,
            message: 'Selected Woohoo product not found or invalid SKU'
        };
    }

    // Verify SKU uniqueness
    if (sku) {
        const [[existingSku]] = await pool.query('SELECT id, status, store_id FROM gift_cards WHERE sku = ?', [sku.trim()]);
        if (existingSku) {
            if (existingSku.status === 0) {
                // Reactivate and update instead of throwing unique constraint error
                await pool.query(
                    'UPDATE gift_cards SET store_id = ?, category_id = ?, status = 1, api_provider = ?, gift_card_image = COALESCE(?, gift_card_image) WHERE id = ?',
                    [store_id, primaryCategoryId, apiProvider, data.giftcard_image || null, existingSku.id]
                );
                await syncGiftCardCategories(pool, existingSku.id, resolvedCategoryIds);
                return {
                    success: true,
                    statusCode: 200,
                    message: 'Gift card mapped successfully',
                    data: { id: existingSku.id }
                };
            }
            return {
                success: false,
                statusCode: 400,
                message: 'Gift card SKU must be unique'
            };
        }
    }

    // Sync to woohoo_products table locally
    try {
        let woohooCategoryId = null;
        if (liveProd.category_id) {
            woohooCategoryId = liveProd.category_id;
        } else if (liveProd.categories && liveProd.categories.length > 0) {
            const firstCat = liveProd.categories[0];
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

        await saveProductsToDB([liveProd], categoryId);
    } catch (err) {
        console.error(`Failed to sync product to local woohoo_products table:`, err);
    }

    // Mapped fields from Woohoo liveProd response
    const gift_card_name = liveProd.name || null;
    const woohoo_product_id = liveProd.id ? String(liveProd.id) : null;
    const brand_name = liveProd.brandName || null;
    const brand_code = liveProd.brandCode || null;
    const description = liveProd.description || null;
    const short_description = liveProd.shortDescription || null;
    const things_to_note = liveProd.importantInstructions || null;
    const redeem_steps = liveProd.tnc?.content || null;
    const min_denomination = liveProd.price?.min !== undefined ? parseFloat(liveProd.price.min) : null;
    const max_denomination = liveProd.price?.max !== undefined ? parseFloat(liveProd.price.max) : null;
    const validity = liveProd.expiry || null;
    const brand_logo = liveProd.brandLogo || null;
    const categories = liveProd.categories ? JSON.stringify(liveProd.categories) : null;
    const discounts = liveProd.discounts ? JSON.stringify(liveProd.discounts) : null;
    const corporate_discounts = liveProd.corporateDiscounts ? JSON.stringify(liveProd.corporateDiscounts) : null;
    const product_type = liveProd.type || null;
    const payout_enabled = liveProd.payout?.enabled ? 1 : 0;
    const currency_code = liveProd.price?.currency?.code || 'INR';
    const currency_symbol = liveProd.price?.currency?.symbol || '₹';
    const tnc_link = liveProd.tnc?.link || null;
    const sync_response = JSON.stringify(liveProd);

    const connection = await pool.getConnection();
    await connection.beginTransaction();

    try {
        const [columns] = await connection.query('DESCRIBE gift_cards');
        const dbColumns = columns.map(c => c.Field);

        const insertData = {
            store_id,
            sku: sku.trim(),
            category_id: primaryCategoryId,
            woohoo_product_id,
            gift_card_name,
            brand_name,
            brand_code,
            product_type,
            description,
            short_description,
            things_to_note,
            redeem_steps,
            min_denomination,
            max_denomination,
            currency_code,
            currency_symbol,
            validity,
            tnc_link,
            brand_logo,
            categories,
            discounts,
            corporate_discounts,
            payout_enabled,
            sync_response,
            api_provider: apiProvider,
            status: status !== undefined ? toTinyInt(status) : 1,
            gift_card_image: data.giftcard_image || null
        };

        const keysToInsert = Object.keys(insertData).filter(key => dbColumns.includes(key));
        const valuesToInsert = keysToInsert.map(key => insertData[key]);

        const columnSql = keysToInsert.join(', ');
        const placeholderSql = keysToInsert.map(() => '?').join(', ');

        const [result] = await connection.query(
            `INSERT INTO gift_cards (${columnSql}) VALUES (${placeholderSql})`,
            valuesToInsert
        );

        const giftCardId = result.insertId;
        await syncGiftCardCategories(connection, giftCardId, resolvedCategoryIds);

        // Auto-fill Images
        const imagesToInsert = [];
        const getImageUrl = (type) => {
            if (liveProd.images && liveProd.images[type]) {
                return liveProd.images[type];
            }
            if (type === 'thumbnail') return liveProd.image_thumbnail || liveProd.imageThumbnail;
            if (type === 'mobile') return liveProd.image_mobile || liveProd.imageMobile;
            if (type === 'base') return liveProd.image_base || liveProd.imageBase || liveProd.image_desktop || liveProd.imageDesktop;
            if (type === 'small') return liveProd.image_small || liveProd.imageSmall;
            return null;
        };

        const imgTypes = ['thumbnail', 'mobile', 'base', 'small'];
        imgTypes.forEach(type => {
            const url = getImageUrl(type);
            if (url && typeof url === 'string' && url.trim() !== '') {
                imagesToInsert.push({
                    type,
                    url: url.trim()
                });
            }
        });

        for (const img of imagesToInsert) {
            await connection.query(
                `INSERT INTO gift_card_images (gift_card_id, image_type, image_url) VALUES (?, ?, ?)`,
                [giftCardId, img.type, img.url]
            );
        }

        await connection.commit();

        return {
            success: true,
            statusCode: 200,
            message: 'Gift card created successfully',
            data: { id: giftCardId }
        };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
};

export const updateGiftCardService = async (id, body) => {
    // Check if gift card exists
    const [[giftCard]] = await pool.query('SELECT id FROM gift_cards WHERE id = ?', [id]);
    if (!giftCard) {
        return {
            success: false,
            statusCode: 404,
            message: 'Gift card not found'
        };
    }

    const [columns] = await pool.query('DESCRIBE gift_cards');
    const dbColumns = columns.map(c => c.Field);

    const updateData = {};
    let resolvedCategoryIds = null;

    if (body.category_ids !== undefined || body.category_id !== undefined) {
        resolvedCategoryIds = parseCategoryIds(body.category_id, body.category_ids);
        if (resolvedCategoryIds.length === 0) {
            return {
                success: false,
                statusCode: 400,
                message: 'At least one valid Category ID is required'
            };
        }
        const [categoryRecords] = await pool.query('SELECT id FROM categories WHERE id IN (?)', [resolvedCategoryIds]);
        if (categoryRecords.length !== resolvedCategoryIds.length) {
            return {
                success: false,
                statusCode: 404,
                message: 'One or more Categories not found'
            };
        }
        updateData.category_id = resolvedCategoryIds[0];
    }

    if (body.store_id !== undefined) updateData.store_id = Number(body.store_id);
    if (body.sku !== undefined) updateData.sku = body.sku.trim();
    if (body.gift_card_name !== undefined && body.gift_card_name !== null) {
        updateData.gift_card_name = String(body.gift_card_name).trim();
    }
    if (body.status !== undefined) updateData.status = toTinyInt(body.status);
    if (body.giftcard_image !== undefined) updateData.gift_card_image = body.giftcard_image;

    const keysToUpdate = Object.keys(updateData).filter(key => dbColumns.includes(key));
    
    if (keysToUpdate.length > 0) {
        const setSql = keysToUpdate.map(key => `${key} = ?`).join(', ');
        const valuesToUpdate = keysToUpdate.map(key => updateData[key]);
        valuesToUpdate.push(id);
        
        await pool.query(`UPDATE gift_cards SET ${setSql} WHERE id = ?`, valuesToUpdate);
    }

    if (resolvedCategoryIds) {
        await syncGiftCardCategories(pool, Number(id), resolvedCategoryIds);
    }

    return {
        success: true,
        statusCode: 200,
        message: 'Gift card updated successfully',
        data: { id: parseInt(id), ...updateData, ...(resolvedCategoryIds ? { category_ids: resolvedCategoryIds } : {}) }
    };
};

/**
 * Delete a gift card
 */
export const deleteGiftCardService = async (id) => {
    const connection = await pool.getConnection();
    await connection.beginTransaction();

    try {
        // Find if gift card exists
        const [[giftCard]] = await connection.query('SELECT id FROM gift_cards WHERE id = ?', [id]);
        if (!giftCard) {
            await connection.rollback();
            return {
                success: false,
                statusCode: 404,
                message: 'Gift card not found'
            };
        }

        // Hard delete: remove associated images, category mappings, then the gift card itself
        await connection.query('DELETE FROM gift_card_images WHERE gift_card_id = ?', [id]);
        await connection.query('DELETE FROM gift_card_categories WHERE gift_card_id = ?', [id]);
        await connection.query('DELETE FROM gift_cards WHERE id = ?', [id]);

        await connection.commit();

        return {
            success: true,
            statusCode: 200,
            message: 'Gift card deleted successfully',
            data: { id: parseInt(id) }
        };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
};

/**
 * Fetch active gift cards - Public/Customer API
 */
export const getClientGiftCardsService = async (filters = {}) => {
    try {
        const {
            store_id,
            category_id,
            search,
            page,
            limit,
            sort_by = 'id',
            sort_order = 'DESC'
        } = filters;

        const params = [];
        let whereClauses = ['gc.status = 1', 's.status = 1'];

        if (store_id) {
            whereClauses.push('gc.store_id = ?');
            params.push(parseInt(store_id));
        }

        if (category_id) {
            whereClauses.push('(EXISTS (SELECT 1 FROM gift_card_categories gcc WHERE gcc.gift_card_id = gc.id AND gcc.category_id = ?) OR gc.category_id = ?)');
            const parsedCat = parseInt(category_id);
            params.push(parsedCat, parsedCat);
        }

        if (search) {
            whereClauses.push('(gc.gift_card_name LIKE ? OR gc.sku LIKE ? OR s.store_name LIKE ?)');
            const searchPattern = `%${search}%`;
            params.push(searchPattern, searchPattern, searchPattern);
        }

        const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

        // Whitelist sorting parameters to avoid SQL injection
        const allowedSortFields = ['id', 'gift_card_name', 'created_at'];
        const targetSortField = allowedSortFields.includes(sort_by) ? `gc.${sort_by}` : 'gc.id';
        const targetSortOrder = ['ASC', 'DESC'].includes(sort_order.toUpperCase()) ? sort_order.toUpperCase() : 'DESC';

        // Fetch total count for pagination metadata
        const countSql = `
            SELECT COUNT(*) as total
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            ${whereSql}
        `;
        const [[{ total }]] = await pool.query(countSql, params);

        const sanitized = sanitizePaginationParams(page, limit, 20);

        // Fetch paginated gift cards
        const querySql = `
            SELECT gc.id, gc.category_id, gc.store_id, gc.sku, gc.gift_card_name,
                   gc.product_type, gc.min_denomination, gc.max_denomination,
                   gc.validity, gc.gift_card_image, gc.status,
                   gc.discounts, gc.brand_name, gc.description, gc.short_description,
                   gc.things_to_note, gc.redeem_steps, gc.tnc_link, gc.brand_logo,
                   gc.currency_code, gc.currency_symbol, gc.payout_enabled,
                   s.store_name, s.logo as store_logo, c.category_name
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            LEFT JOIN categories c ON gc.category_id = c.id
            ${whereSql}
            ORDER BY ${targetSortField} ${targetSortOrder}
            LIMIT ? OFFSET ?
        `;
        const queryParams = [...params, sanitized.limit, sanitized.offset];

        const [giftCards] = await pool.query(querySql, queryParams);

        if (giftCards.length === 0) {
            return {
                success: true,
                statusCode: 200,
                message: 'No gift cards found',
                data: [],
                pagination: buildPagination(total, sanitized.page, sanitized.limit)
            };
        }

        // Fetch images for the active gift cards
        const activeGiftCardIds = giftCards.map(gc => gc.id);
        const [images] = await pool.query(
            'SELECT id, gift_card_id, image_url, image_type, created_at, updated_at FROM gift_card_images WHERE gift_card_id IN (?)',
            [activeGiftCardIds]
        );

        // Map images to their respective gift cards, grouped by image_type
        const imageMap = {};
        images.forEach(img => {
            if (!imageMap[img.gift_card_id]) {
                imageMap[img.gift_card_id] = {
                    mobile_images: [],
                    desktop_images: []
                };
            }

            const imgData = {
                id: img.id,
                image_url: img.image_url,
                created_at: img.created_at,
                updated_at: img.updated_at
            };

            if (img.image_type === 'mobile') {
                imageMap[img.gift_card_id].mobile_images.push(imgData);
            } else {
                imageMap[img.gift_card_id].desktop_images.push(imgData);
            }
        });

        await Promise.all(
            giftCards.map(async (gc) => {
                const grouped = imageMap[gc.id] || { mobile_images: [], desktop_images: [] };
                gc.mobile_images = grouped.mobile_images;
                gc.desktop_images = grouped.desktop_images;

                const applicableOffer = await getApplicableOffer(gc.id);
                if (applicableOffer) {
                    const valNum = parseFloat(applicableOffer.value) || 0;
                    const offerTypeNum = Number(applicableOffer.offer_type) || 1;
                    gc.offer_type = offerTypeNum;
                    gc.discount_percentage = valNum;
                    gc.display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                        ? `${valNum}% OFF`
                        : `${valNum}% Cashback`;
                    return;
                }

                // Fallback: parse discount percentage from discounts JSON
                let pct = 0;
                if (gc.discounts) {
                    try {
                        const parsed = typeof gc.discounts === 'string' ? JSON.parse(gc.discounts) : gc.discounts;
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            const firstVal = parsed[0].value || parsed[0].discount || parsed[0].percentage;
                            if (firstVal !== undefined) {
                                pct = parseFloat(firstVal) || 0;
                            }
                        }
                    } catch (e) {
                        // ignore
                    }
                }
                gc.discount_percentage = pct;
                gc.offer_type = pct > 0 ? OFFER_TYPE.INSTANT_DISCOUNT : null;
                gc.display_text = pct > 0 ? `${pct}% OFF` : null;
            })
        );

        return {
            success: true,
            statusCode: 200,
            message: 'Gift cards fetched successfully',
            data: giftCards,
            pagination: buildPagination(total, sanitized.page, sanitized.limit)
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Fetch a single active gift card by ID - Public/Customer API
 */
export const getClientGiftCardByIdService = async (id) => {
    try {
        const [[giftCard]] = await pool.query(`
            SELECT gc.id, gc.category_id, gc.store_id, gc.sku, gc.gift_card_name,
                   gc.product_type, gc.min_denomination, gc.max_denomination,
                   gc.validity, gc.gift_card_image, gc.status,
                   gc.discounts, gc.brand_name, gc.description, gc.short_description,
                   gc.things_to_note, gc.redeem_steps, gc.tnc_link, gc.brand_logo,
                   gc.currency_code, gc.currency_symbol, gc.payout_enabled, gc.total_views,
                   s.store_name, s.logo as store_logo, c.category_name
            FROM gift_cards gc
            LEFT JOIN stores s ON gc.store_id = s.id
            LEFT JOIN categories c ON gc.category_id = c.id
            WHERE gc.id = ? AND gc.status = 1 AND s.status = 1
        `, [id]);

        if (!giftCard) {
            return {
                success: false,
                statusCode: 404,
                message: 'Gift card not found or is inactive'
            };
        }

        // Increment total_views in background or await it
        await pool.query('UPDATE gift_cards SET total_views = total_views + 1 WHERE id = ?', [id]);
        giftCard.total_views = (giftCard.total_views || 0) + 1;

        const applicableOffer = await getApplicableOffer(giftCard.id);

        const valNum = applicableOffer ? parseFloat(applicableOffer.value) : 0;
        const offerTypeNum = applicableOffer ? Number(applicableOffer.offer_type) : 1;
        let display_text = '0%';
        if (applicableOffer) {
            display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                ? `${valNum}% OFF`
                : `${valNum}% Cashback`;
        }

        giftCard.offer_type = offerTypeNum;
        giftCard.discount_percentage = valNum;
        giftCard.display_text = display_text;

        return {
            success: true,
            statusCode: 200,
            message: 'Gift card details fetched successfully',
            data: giftCard
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Build Pine Labs / Woohoo API payload using exact static layout requested
 */
export const buildWoohooPayload = ({ sku, price, qty, amount, refno }) => {
  const qtyInt = parseInt(qty, 10) || 1;
  return {
    address: {
      firstname: "John",
      lastname: "Doe",
      email: "johndoe@example.com",
      telephone: "+918884520003",
      line1: "Koramangala",
      line2: "Bangalore",
      city: "bangalore",
      region: "Karnataka",
      country: "IN",
      postcode: "560095",
      billToThis: true
    },
    payments: [
      {
        code: "svc",
        amount: parseFloat(amount) // dynamic — total order amount
      }
    ],
    refno: refno,                 // dynamic — e.g. "ORDER_20260618_1095"
    syncOnly: qtyInt > 5 ? false : true,
    deliveryMode: "API",
    products: [
      {
        sku: sku,                 // dynamic — e.g. "EGCGBNIK001"
        price: parseFloat(price), // dynamic — e.g. 1000
        qty: qtyInt,              // dynamic — e.g. 1
        currency: 356             // static — INR
      }
    ]
  };
};

/**
 * Connect to Woohoo API and place order
 */
export const placeGiftCardOrder = async ({ sku, price, qty, amount, refno }) => {
    try {
        logger.info(`[GiftCard Service] Placing Woohoo order. Ref: ${refno}, SKU: ${sku}`);
        
        // Fetch api_provider from database for the given SKU
        const [[giftCard]] = await pool.query(
            'SELECT api_provider FROM gift_cards WHERE sku = ? LIMIT 1',
            [sku]
        );
        
        const provider = giftCard ? giftCard.api_provider : API_PROVIDER.WOOHOO;
        logger.info(`[GiftCard Service] Resolved api_provider "${provider}" for SKU: ${sku}`);

        let bearerToken;
        let responseData;
        const payload = buildWoohooPayload({ sku, price, qty, amount, refno });
        logger.info(`[Woohoo API Request Body]: ${JSON.stringify(payload, null, 2)}`);
        
        try {
            if (provider === API_PROVIDER.WOOHOO2) {
                bearerToken = await getWoohoo2Token();
                responseData = await placeWoohoo2Order(bearerToken, payload);
            } else {
                bearerToken = await getWoohooToken();
                responseData = await placeWoohooOrder(bearerToken, payload);
            }
        } catch (firstErr) {
            const firstErrStr = String(firstErr.response?.data?.message || firstErr.message || '').toLowerCase();
            const isTokenError = firstErr.response?.status === 401 || 
                                 firstErrStr.includes('token_rejected') || 
                                 firstErrStr.includes('signature_invalid') ||
                                 firstErrStr.includes('unauthorized');

            if (isTokenError) {
                logger.warn(`[GiftCard Service] Woohoo Token rejected/expired (${firstErrStr}). Force-refreshing token and retrying...`);
                if (provider === API_PROVIDER.WOOHOO2) {
                    bearerToken = await refreshWoohoo2Token();
                    responseData = await placeWoohoo2Order(bearerToken, payload);
                } else {
                    bearerToken = await refreshWoohooToken();
                    responseData = await placeWoohooOrder(bearerToken, payload);
                }
            } else {
                throw firstErr;
            }
        }
        
        logger.info(`[Woohoo API Response Body]: ${JSON.stringify(responseData, null, 2)}`);
        
        logger.info(`[GiftCard Service] Woohoo response status: ${responseData.status}`);
        return {
            success: true,
            data: responseData
        };
    } catch (error) {
        const errorMsg = error.response?.data?.message || error.message;
        logger.error('[GiftCard Service] Woohoo API call failed', { error: errorMsg });
        import('../../utils/errorLogger.js')
            .then(({ logWoohooError }) =>
                logWoohooError({
                    action: 'Gift Card Order API',
                    url: error.config?.url,
                    method: error.config?.method?.toUpperCase() || 'POST',
                    requestData: error.config?.data,
                    responseData: error.response?.data,
                    statusCode: error.response?.status || 502,
                    error
                })
            )
            .catch(() => {});
        return {
            success: false,
            error: errorMsg
        };
    }
};

/**
 * Fetch top 6 trending gift cards by total_views - Public/Customer API
 */
export const getTrendingGiftCardsService = async () => {
    try {
        const [rows] = await pool.query(`
            SELECT gc.id, gc.gift_card_image, gc.store_id, gc.gift_card_name, gc.brand_name
            FROM gift_cards gc
            WHERE gc.status = 1
            ORDER BY gc.total_views DESC, gc.id DESC
            LIMIT 6
        `);

        if (rows.length === 0) {
            return {
                success: true,
                statusCode: 200,
                message: 'No trending gift cards found',
                data: []
            };
        }

        const trendingCards = await Promise.all(
            rows.map(async (gc) => {
                const applicableOffer = await getApplicableOffer(gc.id);
                const valNum = applicableOffer ? parseFloat(applicableOffer.value) : 0;
                const offerTypeNum = applicableOffer ? Number(applicableOffer.offer_type) : 1;

                let display_text = '0%';
                if (applicableOffer) {
                    display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                        ? `${valNum}% OFF`
                        : `${valNum}% Cashback`;
                }

                return {
                    id: gc.id,
                    gift_card_image: gc.gift_card_image || null,
                    offer_type: offerTypeNum,
                    discount_percentage: valNum,
                    display_text
                };
            })
        );

        return {
            success: true,
            statusCode: 200,
            message: 'Trending gift cards fetched successfully',
            data: trendingCards
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Fetch active gift cards grouped by categories - Public/Customer API
 */
export const getGiftCardsByCategoriesService = async () => {
    try {
        const [categories, giftCards] = await Promise.all([
            pool.query('SELECT id, category_name, logo FROM categories WHERE status = 1 ORDER BY id DESC'),
            pool.query(`
                SELECT gc.id, gc.category_id, gc.store_id, gc.sku, gc.gift_card_name,
                       gc.product_type, gc.min_denomination, gc.max_denomination,
                       gc.validity, gc.gift_card_image, gc.status,
                       gc.discounts, gc.brand_name, gc.description, gc.short_description,
                       gc.things_to_note, gc.redeem_steps, gc.tnc_link, gc.brand_logo,
                       gc.currency_code, gc.currency_symbol, gc.payout_enabled,
                       s.store_name, s.logo as store_logo, c.category_name
                FROM gift_cards gc
                LEFT JOIN stores s ON gc.store_id = s.id
                LEFT JOIN categories c ON gc.category_id = c.id
                WHERE gc.status = 1 AND s.status = 1
                ORDER BY gc.id DESC
            `)
        ]);

        const categoriesList = categories[0];
        const giftCardsList = giftCards[0];

        if (giftCardsList.length === 0) {
            const result = categoriesList.map(cat => ({
                id: cat.id,
                category_name: cat.category_name,
                logo: cat.logo || null,
                gift_cards: []
            }));
            return {
                success: true,
                statusCode: 200,
                message: 'Gift cards grouped by categories fetched successfully',
                data: result
            };
        }

        // Fetch images for all active gift cards
        const activeGiftCardIds = giftCardsList.map(gc => gc.id);
        const [images] = await pool.query(
            'SELECT id, gift_card_id, image_url, image_type, created_at, updated_at FROM gift_card_images WHERE gift_card_id IN (?)',
            [activeGiftCardIds]
        );

        // Map images to their respective gift cards, grouped by image_type
        const imageMap = {};
        images.forEach(img => {
            if (!imageMap[img.gift_card_id]) {
                imageMap[img.gift_card_id] = {
                    mobile_images: [],
                    desktop_images: []
                };
            }
            const imgData = {
                id: img.id,
                image_url: img.image_url,
                created_at: img.created_at,
                updated_at: img.updated_at
            };
            if (img.image_type === 'mobile') {
                imageMap[img.gift_card_id].mobile_images.push(imgData);
            } else {
                imageMap[img.gift_card_id].desktop_images.push(imgData);
            }
        });

        // Map over giftCardsList and concurrently resolve applicable offer details
        const formattedGiftCards = await Promise.all(
            giftCardsList.map(async (gc) => {
                const grouped = imageMap[gc.id] || { mobile_images: [], desktop_images: [] };
                
                // Get applicable offer info
                const applicableOffer = await getApplicableOffer(gc.id);
                const valNum = applicableOffer ? parseFloat(applicableOffer.value) : 0;
                const offerTypeNum = applicableOffer ? Number(applicableOffer.offer_type) : 1;

                let display_text = '0%';
                if (applicableOffer) {
                    display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                        ? `${valNum}% OFF`
                        : `${valNum}% Cashback`;
                }

                // Fallback discount check from discounts field
                let pct = valNum;
                if (pct === 0 && gc.discounts) {
                    try {
                        const parsed = typeof gc.discounts === 'string' ? JSON.parse(gc.discounts) : gc.discounts;
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            const firstVal = parsed[0].value || parsed[0].discount || parsed[0].percentage;
                            if (firstVal !== undefined) {
                                pct = parseFloat(firstVal) || 0;
                            }
                        }
                    } catch (e) {
                        // ignore
                    }
                }

                return {
                    id: gc.id,
                    category_id: gc.category_id,
                    image: gc.gift_card_image,
                    offer_type: offerTypeNum,
                    display_text
                };
            })
        );

        // Group the formatted gift cards by category ID
        const giftCardsByCategory = {};
        formattedGiftCards.forEach(gc => {
            if (gc.category_id) {
                if (!giftCardsByCategory[gc.category_id]) {
                    giftCardsByCategory[gc.category_id] = [];
                }
                const { category_id, ...gcData } = gc;
                giftCardsByCategory[gc.category_id].push(gcData);
            }
        });

        // Combine categories and their mapped gift cards
        const result = categoriesList.map(cat => ({
            id: cat.id,
            category_name: cat.category_name,
            logo: cat.logo || null,
            gift_cards: giftCardsByCategory[cat.id] || []
        }));

        return {
            success: true,
            statusCode: 200,
            message: 'Gift cards  by categories fetched successfully',
            data: result
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Fetch gift cards by category ID (Simplified response)
 */
export const getGiftCardsByCategoryIdService = async (categoryId) => {
    try {
        const isAllCategories = String(categoryId || '').trim().toLowerCase() === 'all';
        const [rows] = isAllCategories
            ? await pool.query(`
                SELECT id, gift_card_image
                FROM gift_cards 
                WHERE status = 1
                ORDER BY id DESC
            `)
            : await pool.query(`
                SELECT DISTINCT gc.id, gc.gift_card_image
                FROM gift_cards gc
                LEFT JOIN gift_card_categories gcc ON gcc.gift_card_id = gc.id
                WHERE gc.status = 1 AND (gcc.category_id = ? OR gc.category_id = ?)
            `, [categoryId, categoryId]);

        const giftCards = await Promise.all(
            rows.map(async (gc) => {
                const applicableOffer = await getApplicableOffer(gc.id);
                const valNum = applicableOffer ? parseFloat(applicableOffer.value) : 0;
                const offerTypeNum = applicableOffer ? Number(applicableOffer.offer_type) : 1;

                let display_text = '0%';
                if (applicableOffer) {
                    display_text = offerTypeNum === OFFER_TYPE.INSTANT_DISCOUNT
                        ? `${valNum}% OFF`
                        : `${valNum}% Cashback`;
                }

                return {
                    id: gc.id,
                    gift_card_image: gc.gift_card_image || null,
                    offer_type: offerTypeNum,
                    discount_percentage: valNum,
                    display_text
                };
            })
        );

        return {
            success: true,
            statusCode: 200,
            message: 'Gift cards fetched successfully',
            data: giftCards
        };
    } catch (error) {
        throw error;
    }
};
