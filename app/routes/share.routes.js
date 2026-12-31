import express from 'express';
import pool from '../config/dbConfig.js';
import { getApplicableOffer } from '../services/offers/offers.service.js';
import { OFFER_TYPE } from '../config/constant/constant.js';

const router = express.Router();

const escapeHtml = (str = '') =>
    String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

/**
 * Dynamic Open Graph metadata endpoint for social link previews
 * GET /api/v1/share/gift-card/:id
 */
router.get('/gift-card/:id', async (req, res) => {
    const giftCardId = parseInt(req.params.id, 10);
    const frontendBase = process.env.FRONTEND_URL || 'https://shoptosave.in';
    const targetUrl = Number.isFinite(giftCardId) && giftCardId > 0
        ? `${frontendBase}/gift-card/${giftCardId}`
        : frontendBase;

    try {
        if (!Number.isFinite(giftCardId) || giftCardId <= 0) {
            return res.redirect(frontendBase);
        }

        const [rows] = await pool.query(
            `SELECT gc.id, gc.gift_card_name, gc.gift_card_image, gc.description, s.store_name
             FROM gift_cards gc
             LEFT JOIN stores s ON gc.store_id = s.id
             WHERE gc.id = ? AND gc.status = 1
             LIMIT 1`,
            [giftCardId]
        );

        if (rows.length === 0) {
            return res.redirect(frontendBase);
        }

        const gc = rows[0];
        const offer = await getApplicableOffer(gc.id);
        const discountVal = offer ? parseFloat(offer.value) : 0;
        const isCashback = offer && Number(offer.offer_type) === OFFER_TYPE.CASHBACK;
        const discountLabel = discountVal > 0
            ? `${discountVal}% ${isCashback ? 'Cashback' : 'OFF'}`
            : '';

        const productName = gc.gift_card_name || gc.store_name || 'Gift Card';
        const ogTitle = discountLabel
            ? `${productName} (${discountLabel}) | ShopToSave`
            : `${productName} | ShopToSave`;

        const cleanDesc = (gc.description || '')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const ogDesc = cleanDesc
            ? cleanDesc.slice(0, 160)
            : (discountLabel
                ? `Get amazing discounts up to ${discountLabel} on ${productName} at ShopToSave!`
                : `Buy ${productName} on ShopToSave with instant delivery & rewards.`);

        const apiBase = `${req.protocol}://${req.get('host')}`;
        const ogImage = gc.gift_card_image
            ? (gc.gift_card_image.startsWith('http') ? gc.gift_card_image : `${apiBase}${gc.gift_card_image}`)
            : `${frontendBase}/favicon.ico`;

        const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(ogTitle)}</title>
  <meta name="description" content="${escapeHtml(ogDesc)}" />
  <meta property="og:type" content="product" />
  <meta property="og:site_name" content="ShopToSave" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDesc)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta property="og:url" content="${escapeHtml(targetUrl)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(ogTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(ogDesc)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />
  <meta http-equiv="refresh" content="0;url=${escapeHtml(targetUrl)}" />
</head>
<body>
  <script>window.location.replace(${JSON.stringify(targetUrl)});</script>
  <p>Redirecting to <a href="${escapeHtml(targetUrl)}">${escapeHtml(productName)} on ShopToSave</a>...</p>
</body>
</html>`;

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(html);
    } catch (error) {
        return res.redirect(targetUrl);
    }
});

export default router;
