const express = require('express');
const { Property } = require('../models/Property');
const User = require('../models/User');

const router = express.Router();

const BASE_URL = (process.env.PUBLIC_URL || process.env.CLIENT_URL || 'https://www.realestatetamilnadu.com').replace(/\/+$/, '');

const TAMIL_NADU_DISTRICTS = [
  'Ariyalur', 'Chengalpattu', 'Chennai', 'Coimbatore', 'Cuddalore', 'Dharmapuri',
  'Dindigul', 'Erode', 'Kallakurichi', 'Kanchipuram', 'Kanyakumari', 'Karur',
  'Krishnagiri', 'Madurai', 'Mayiladuthurai', 'Nagapattinam', 'Namakkal', 'Nilgiris',
  'Perambalur', 'Pudukkottai', 'Ramanathapuram', 'Ranipet', 'Salem', 'Sivaganga',
  'Tenkasi', 'Thanjavur', 'Theni', 'Thoothukudi', 'Tiruchirappalli', 'Tirunelveli',
  'Tirupathur', 'Tiruppur', 'Tiruvallur', 'Tiruvannamalai', 'Tiruvarur', 'Vellore',
  'Viluppuram', 'Virudhunagar'
];

const escapeXml = (value = '') =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/**
 * Dynamic XML Sitemap conforming to sitemaps.org protocol 0.9 & Google Image Sitemap
 * Includes:
 * 1. Root & primary landing pages (clean URLs without # fragments)
 * 2. District-specific property query hubs across all 38 districts
 * 3. Dynamic active/verified property detail pages with Google Image metadata
 * 4. Dynamic verified mediator profile pages
 */
router.get('/sitemap.xml', async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];

    // Core high-authority static landing URLs (No # fragments)
    const staticUrls = [
      { loc: `${BASE_URL}/`, priority: '1.0', changefreq: 'daily', lastmod: today },
      { loc: `${BASE_URL}/properties`, priority: '0.95', changefreq: 'daily', lastmod: today },
      { loc: `${BASE_URL}/mediators`, priority: '0.9', changefreq: 'daily', lastmod: today },
      { loc: `${BASE_URL}/pricing`, priority: '0.8', changefreq: 'weekly', lastmod: today },
      { loc: `${BASE_URL}/about-us`, priority: '0.7', changefreq: 'monthly', lastmod: today },
      { loc: `${BASE_URL}/contact`, priority: '0.8', changefreq: 'monthly', lastmod: today },
      { loc: `${BASE_URL}/faq`, priority: '0.6', changefreq: 'monthly', lastmod: today },
      { loc: `${BASE_URL}/terms-and-conditions`, priority: '0.5', changefreq: 'monthly', lastmod: today },
      { loc: `${BASE_URL}/privacy-policy`, priority: '0.5', changefreq: 'monthly', lastmod: today },
      { loc: `${BASE_URL}/refund-policy`, priority: '0.5', changefreq: 'monthly', lastmod: today },
    ];

    // District-specific programmatic search hubs (No # fragments)
    const districtUrls = TAMIL_NADU_DISTRICTS.map((district) => ({
      loc: `${BASE_URL}/properties?location=${encodeURIComponent(district)}`,
      priority: '0.85',
      changefreq: 'weekly',
      lastmod: today,
    }));

    // Dynamic Live Properties (Approved & Active) with Google Image Sitemap tags
    let propertyUrls = [];
    try {
      const properties = await Property.find({
        $or: [
          { status: 'available' },
          { approvalStatus: 'approved' },
          { isApproved: true },
        ],
      })
        .select('_id propertyId title images updatedAt createdAt')
        .sort({ updatedAt: -1 })
        .limit(2000)
        .lean();

      propertyUrls = properties.map((p) => {
        const id = p.propertyId || p._id;
        const lastmodDate = p.updatedAt || p.createdAt || new Date();
        const lastmod = new Date(lastmodDate).toISOString().split('T')[0];
        
        let primaryImgUrl = '';
        if (p.images && p.images.length > 0 && p.images[0]) {
          const raw = String(p.images[0]).trim().replace(/\\/g, '/');
          if (raw.startsWith('http://') || raw.startsWith('https://')) {
            primaryImgUrl = raw;
          } else {
            const cleanPath = raw.startsWith('/') ? raw : `/${raw}`;
            primaryImgUrl = `${BASE_URL}${cleanPath}`;
          }
        }

        return {
          loc: `${BASE_URL}/property/${encodeURIComponent(id)}`,
          priority: '0.85',
          changefreq: 'weekly',
          lastmod,
          image: primaryImgUrl ? {
            loc: primaryImgUrl,
            title: p.title || 'Real Estate Property Tamil Nadu',
          } : null,
        };
      });
    } catch (dbErr) {
      console.warn('[Sitemap] Property query warning:', dbErr.message);
    }

    // Dynamic Verified Mediators
    let mediatorUrls = [];
    try {
      const mediators = await User.find({
        role: 'mediator',
        isActive: true,
      })
        .select('_id updatedAt createdAt')
        .sort({ updatedAt: -1 })
        .limit(500)
        .lean();

      mediatorUrls = mediators.map((m) => {
        const lastmodDate = m.updatedAt || m.createdAt || new Date();
        const lastmod = new Date(lastmodDate).toISOString().split('T')[0];
        return {
          loc: `${BASE_URL}/mediator/${encodeURIComponent(m._id)}`,
          priority: '0.75',
          changefreq: 'weekly',
          lastmod,
        };
      });
    } catch (dbErr) {
      console.warn('[Sitemap] Mediator query warning:', dbErr.message);
    }

    const allUrls = [...staticUrls, ...districtUrls, ...propertyUrls, ...mediatorUrls];

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n`;
    xml += `        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"\n`;
    xml += `        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n`;
    xml += `        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9 http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">\n`;

    for (const item of allUrls) {
      xml += `  <url>\n`;
      xml += `    <loc>${escapeXml(item.loc)}</loc>\n`;
      if (item.lastmod) xml += `    <lastmod>${item.lastmod}</lastmod>\n`;
      if (item.changefreq) xml += `    <changefreq>${item.changefreq}</changefreq>\n`;
      if (item.priority) xml += `    <priority>${item.priority}</priority>\n`;
      if (item.image && item.image.loc) {
        xml += `    <image:image>\n`;
        xml += `      <image:loc>${escapeXml(item.image.loc)}</image:loc>\n`;
        if (item.image.title) {
          xml += `      <image:title>${escapeXml(item.image.title)}</image:title>\n`;
        }
        xml += `    </image:image>\n`;
      }
      xml += `  </url>\n`;
    }

    xml += `</urlset>`;

    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600, s-maxage=14400');
    return res.send(xml);
  } catch (error) {
    console.error('[Sitemap Generator Error]:', error);
    return res.status(500).send('Error generating sitemap');
  }
});

/**
 * Clean & Permissive robots.txt
 * Declares Sitemap, allows major search crawlers & AI agents
 */
router.get('/robots.txt', (req, res) => {
  const robots = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /dashboard',
    '',
    '# Major Search Engines & AI Crawlers explicitly welcomed',
    'User-agent: Googlebot',
    'Allow: /',
    '',
    'User-agent: Bingbot',
    'Allow: /',
    '',
    'User-agent: Slurp',
    'Allow: /',
    '',
    'User-agent: DuckDuckBot',
    'Allow: /',
    '',
    'User-agent: Applebot',
    'Allow: /',
    '',
    'User-agent: GPTBot',
    'Allow: /',
    '',
    'User-agent: ChatGPT-User',
    'Allow: /',
    '',
    'User-agent: Claude-Web',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    `Sitemap: ${BASE_URL}/sitemap.xml`,
    '',
  ].join('\n');

  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=86400');
  return res.send(robots);
});

/**
 * Standard llms.txt for AI Agents (ChatGPT, Perplexity, Claude, Google Gemini)
 * Formatted according to the llmstxt.org specification
 */
router.get('/llms.txt', (req, res) => {
  const markdown = `# Real Estate Tamil Nadu (realestatetamilnadu.com)
> Tamil Nadu's Premier Verified Real Estate Marketplace for Residential Plots, Agricultural Land, Luxury Villas, Independent Houses, and Commercial Properties across all 38 districts.

## About Real Estate Tamil Nadu
Real Estate Tamil Nadu is an all-in-one real estate platform operating throughout the State of Tamil Nadu, India. The platform connects property buyers, individual property sellers, and certified local real estate mediators.

- **Website**: ${BASE_URL}
- **Official Email**: realestatetamilnaduleads@gmail.com
- **Customer Helpline**: +91 90875 70100
- **Headquarters**: Vellore - Tiruvannamalai Road, Polur, Tamil Nadu 606803, India

## Key Offerings
- **Residential Plots & Layouts**: DTCP and CMDA approved plots across Chennai, Coimbatore, Madurai, Tiruchirappalli, Salem, and emerging suburban corridors.
- **Agricultural & Farm Land**: Verified fertile farmlands and plantation properties across Tiruvannamalai, Erode, Dindigul, Nilgiris, and Thanjavur.
- **Villas & Independent Houses**: Gated community villas, duplex homes, and independent houses.
- **Commercial Real Estate**: Retail shops, showroom spaces, warehousing, and commercial land along state & national highways.
- **Verified Mediator Network**: Local licensed mediators in every taluk and district providing transparent property verification and field inspections.

## Core Navigation URLs
- **Homepage**: ${BASE_URL}/
- **Property Search & Listings**: ${BASE_URL}/properties
- **Find Certified Mediators**: ${BASE_URL}/mediators
- **Pricing & Subscription Plans**: ${BASE_URL}/pricing
- **About the Company**: ${BASE_URL}/about-us
- **Contact & Support**: ${BASE_URL}/contact
- **Frequently Asked Questions**: ${BASE_URL}/faq
- **XML Sitemap**: ${BASE_URL}/sitemap.xml

## Coverage Across 38 Tamil Nadu Districts
Chennai, Coimbatore, Madurai, Tiruchirappalli, Salem, Tiruppur, Erode, Tiruvannamalai, Vellore, Kanchipuram, Chengalpattu, Tiruvallur, Dindigul, Thanjavur, Ranipet, Tirupathur, Cuddalore, Viluppuram, Kallakurichi, Dharmapuri, Krishnagiri, Namakkal, Karur, Perambalur, Ariyalur, Nagapattinam, Mayiladuthurai, Tiruvarur, Pudukkottai, Sivaganga, Ramanathapuram, Virudhunagar, Theni, Tenkasi, Thoothukudi, Tirunelveli, Kanyakumari, Nilgiris.
`;

  res.set('Content-Type', 'text/markdown; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=86400');
  return res.send(markdown);
});

module.exports = router;
