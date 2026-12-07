import { HttpError } from './errors.js';
import { findWilaya } from './data/wilayas.js';

const MAX_PRICE = 10_000_000; // DZD, whole units only
const MAX_QUANTITY = 99;
const ORDER_STATUSES = new Set(['pending', 'confirmed', 'shipped']);

function fail(message, fields) {
  throw new HttpError(422, 'VALIDATION_ERROR', message, fields);
}

function ensureObject(body) {
  if (body === undefined || body === null) {
    fail('A JSON body is required.');
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    fail('JSON body must be an object.');
  }
}

function stripControlCharacters(value) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function singleLine(value) {
  return stripControlCharacters(value).replace(/\s+/g, ' ').trim();
}

function readName(body, key, label, maxLength) {
  const raw = body[key];
  if (typeof raw !== 'string' || !raw.trim()) {
    fail(`${label} is required.`, { [key]: 'Required.' });
  }

  const value = singleLine(raw);
  if (value.length < 2) {
    fail(`${label} must be at least 2 characters.`, { [key]: 'At least 2 characters.' });
  }
  if (value.length > maxLength) {
    fail(`${label} must be ${maxLength} characters or fewer.`, {
      [key]: `Maximum ${maxLength} characters.`,
    });
  }
  return value;
}

/**
 * Normalize a phone number into E.164. Algerian local numbers are converted
 * to +213 automatically; other international numbers are accepted as-is.
 */
export function normalizePhone(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    fail('Phone number is required.', { phone: 'Required.' });
  }

  const value = raw.trim();
  if (!/^[+0-9][0-9\s().-]*$/.test(value)) {
    fail('Enter a valid phone number.', {
      phone: 'Use digits, spaces, +, - or parentheses.',
    });
  }

  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);

  // Accept "+213 0..." as well as the usual local "0...".
  if (digits.startsWith('2130') && digits.length === 13) {
    digits = `213${digits.slice(4)}`;
  }

  if (digits.startsWith('0')) {
    const local = digits.slice(1);
    if (local.length < 8 || local.length > 9) {
      fail('Enter a valid Algerian phone number.', {
        phone: 'Example: 0551 23 45 67.',
      });
    }
    digits = `213${local}`;
  } else if (digits.length === 9 && /^[5-7]/.test(digits)) {
    // Mobile number sent without the leading zero (common in CSV exports).
    digits = `213${digits}`;
  }

  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) {
    fail('Enter a valid phone number with country code.', {
      phone: 'Use 8–15 digits, including the country code.',
    });
  }

  return `+${digits}`;
}

/**
 * Parse a DZD amount. Accepts numbers and common human formats such as
 * "4 500", "4,500" or "4500.00". Prices are stored as whole dinars.
 */
export function parsePrice(value, field = 'price', label = 'Price') {
  if (value === undefined || value === null || value === '') {
    fail(`${label} is required.`, { [field]: 'Required.' });
  }

  let amount;

  if (typeof value === 'number') {
    amount = value;
  } else if (typeof value === 'string') {
    if (value.length > 24) {
      fail(`${label} is not a valid amount.`, { [field]: 'Amount is too long.' });
    }
    const normalized = value.trim().replace(/[\s,\u00a0\u202f\u066c]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
      fail(`${label} must be a number in DZD.`, {
        [field]: 'Example: 4500 or 4 500.',
      });
    }
    amount = Number(normalized);
  } else {
    fail(`${label} must be a number in DZD.`, { [field]: 'Invalid amount.' });
  }

  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    fail(`${label} must be a whole number of dinars.`, {
      [field]: 'Decimals are not supported in DZD amounts.',
    });
  }
  if (amount < 0 || amount > MAX_PRICE) {
    fail(`${label} must be between 0 and ${MAX_PRICE.toLocaleString('en-US')} DZD.`, {
      [field]: 'Amount is out of range.',
    });
  }

  return amount;
}

function readQuantity(value) {
  if (value === undefined || value === null || value === '') return 1;

  const quantity =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{1,3}$/.test(value.trim())
        ? Number(value.trim())
        : NaN;

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    fail(`Quantity must be between 1 and ${MAX_QUANTITY}.`, {
      quantity: `Use a whole number from 1 to ${MAX_QUANTITY}.`,
    });
  }
  return quantity;
}

function readNotes(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    fail('Notes must be text.', { notes: 'Must be text.' });
  }

  const cleaned = stripControlCharacters(value.replace(/\r\n?/g, '\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) return null;
  if (cleaned.length > 500) {
    fail('Notes must be 500 characters or fewer.', { notes: 'Maximum 500 characters.' });
  }
  return cleaned;
}

function readExternalId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    fail('external_id must be text or a number.', {
      external_id: 'Use a string or number.',
    });
  }

  const id = singleLine(String(value));
  if (!id) return null;
  if (id.length > 120) {
    fail('external_id must be 120 characters or fewer.', {
      external_id: 'Maximum 120 characters.',
    });
  }
  return id;
}

function readSource(value) {
  if (value === undefined || value === null || value === '') return 'whatsapp';
  if (typeof value !== 'string') return 'other';

  const source = value.trim().toLowerCase();
  if (['wa', 'whatsapp', 'whatsapp business', 'whatsapp_business'].includes(source)) {
    return 'whatsapp';
  }
  if (['ig', 'insta', 'instagram'].includes(source)) return 'instagram';
  return 'other';
}

/** Used to match catalog names case- and accent-insensitively. */
export function normalizeProductName(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Validate and normalize an incoming order (webhook payload).
 * @param {unknown} body
 * @param {Array<{id: string, name: string, price: number}>} products
 */
export function validateOrderPayload(body, products) {
  ensureObject(body);

  const customerName = readName(body, 'customer_name', 'Customer name', 80);
  const phone = normalizePhone(body.phone);

  const wilaya = findWilaya(body.wilaya);
  if (!wilaya) {
    fail('Wilaya is not recognized.', {
      wilaya: 'Send a name (e.g. Alger) or a code from 1 to 58.',
    });
  }

  let catalogProduct = null;
  if (body.product_id !== undefined && body.product_id !== null && body.product_id !== '') {
    if (typeof body.product_id !== 'string') {
      fail('product_id must be text.', { product_id: 'Use the product id from your catalog.' });
    }
    catalogProduct = products.find((product) => product.id === body.product_id) ?? null;
    if (!catalogProduct) {
      fail('product_id does not exist in your catalog.', {
        product_id: 'Unknown product id.',
      });
    }
  }

  let productName = '';
  if (body.product !== undefined && body.product !== null && body.product !== '') {
    if (typeof body.product !== 'string') {
      fail('Product must be text.', { product: 'Use the product name.' });
    }
    productName = singleLine(body.product);
    if (!productName) {
      fail('Product is required.', { product: 'Required.' });
    }
    if (productName.length > 100) {
      fail('Product must be 100 characters or fewer.', {
        product: 'Maximum 100 characters.',
      });
    }
  }

  if (!catalogProduct && productName) {
    const key = normalizeProductName(productName);
    catalogProduct = products.find((product) => normalizeProductName(product.name) === key) ?? null;
  }

  if (!productName) productName = catalogProduct?.name ?? '';
  if (!productName) {
    fail('Product is required.', { product: 'Send a product name or product_id.' });
  }
  if (catalogProduct) productName = catalogProduct.name;

  if (catalogProduct && !catalogProduct.active) {
    fail(`${catalogProduct.name} is not currently available for orders.`, {
      [body.product_id ? 'product_id' : 'product']: 'Product is inactive in the catalog.',
    });
  }

  const hasPrice = body.price !== undefined && body.price !== null && body.price !== '';
  let unitPrice;

  if (hasPrice) {
    unitPrice = parsePrice(body.price);
  } else if (catalogProduct) {
    unitPrice = catalogProduct.price;
  } else {
    fail('Price is required when the product is not in your catalog.', {
      price: 'Add the product to the catalog or send a price.',
    });
  }

  const quantity = readQuantity(body.quantity);
  const source = readSource(body.source);
  const notes = readNotes(body.notes);
  const externalId = readExternalId(body.external_id);

  return {
    customerName,
    phone,
    wilaya: wilaya.name,
    wilayaCode: wilaya.code,
    productId: catalogProduct?.id ?? null,
    product: productName,
    unitPrice,
    quantity,
    total: unitPrice * quantity,
    source,
    notes,
    externalId,
  };
}

export function validateStatusUpdate(body) {
  ensureObject(body);
  if (typeof body.status !== 'string') {
    fail('Status is required.', { status: 'Use pending, confirmed or shipped.' });
  }

  const status = body.status.trim().toLowerCase();
  if (!ORDER_STATUSES.has(status)) {
    fail('Status must be pending, confirmed or shipped.', {
      status: 'Use pending, confirmed or shipped.',
    });
  }
  return status;
}

export function validateProductCreate(body) {
  ensureObject(body);

  return {
    name: readName(body, 'name', 'Product name', 100),
    price: parsePrice(body.price),
    active: body.active === undefined ? true : readActive(body.active),
  };
}

export function validateProductPatch(body) {
  ensureObject(body);
  const patch = {};

  if (body.name !== undefined) patch.name = readName(body, 'name', 'Product name', 100);
  if (body.price !== undefined) patch.price = parsePrice(body.price);
  if (body.active !== undefined) patch.active = readActive(body.active);

  if (Object.keys(patch).length === 0) {
    fail('Provide at least one of: name, price, active.');
  }
  return patch;
}

function readActive(value) {
  if (typeof value !== 'boolean') {
    fail('Active must be true or false.', { active: 'Use a boolean value.' });
  }
  return value;
}
