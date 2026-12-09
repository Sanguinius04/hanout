import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const DB_VERSION = 1;

async function writeAtomic(filePath, contents) {
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempPath, contents, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, filePath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

function mapOrderRow(row) {
  return {
    id: row.id,
    externalId: row.external_id ?? null,
    customerName: row.customer_name,
    phone: row.phone,
    wilaya: row.wilaya,
    wilayaCode: row.wilaya_code,
    productId: row.product_id ?? null,
    product: row.product,
    unitPrice: Number(row.unit_price),
    quantity: Number(row.quantity),
    total: Number(row.total),
    source: row.source,
    notes: row.notes ?? null,
    status: row.status,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

function mapProductRow(row) {
  return {
    id: row.id,
    name: row.name,
    price: Number(row.price),
    active: Boolean(row.active),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

export class Store extends EventEmitter {
  constructor({ dataDir, databaseUrl = process.env.DATABASE_URL } = {}) {
    super();
    this.dataDir = dataDir;
    this.filePath = dataDir ? path.join(dataDir, 'db.json') : null;
    this.databaseUrl = databaseUrl;
    this.usePostgres = Boolean(databaseUrl);
    this.pool = null;
    this.data = { version: DB_VERSION, orders: [], products: [] };
    this.writeChain = Promise.resolve();
  }

  async #initPostgres() {
    this.pool = new Pool({
      connectionString: this.databaseUrl,
      ssl: { rejectUnauthorized: false },
    });

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        external_id TEXT UNIQUE,
        customer_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        wilaya TEXT NOT NULL,
        wilaya_code TEXT NOT NULL,
        product_id TEXT,
        product TEXT NOT NULL,
        unit_price NUMERIC NOT NULL,
        quantity INTEGER NOT NULL,
        total NUMERIC NOT NULL,
        source TEXT NOT NULL,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        price NUMERIC NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
    `);

    const [ordersRes, productsRes] = await Promise.all([
      this.pool.query('SELECT * FROM orders ORDER BY created_at DESC'),
      this.pool.query('SELECT * FROM products ORDER BY name ASC'),
    ]);

    this.data = {
      version: DB_VERSION,
      orders: ordersRes.rows.map(mapOrderRow),
      products: productsRes.rows.map(mapProductRow),
    };
    return this;
  }

  async init() {
    if (this.usePostgres) {
      return this.#initPostgres();
    }

    await fs.mkdir(this.dataDir, { recursive: true });

    let raw;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.data = { version: DB_VERSION, orders: [], products: [] };
      await this.#persistFile();
      return this;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `Could not parse ${this.filePath}. Fix the JSON or restore a backup before starting.`,
      );
    }

    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.orders) ||
      !Array.isArray(parsed.products)
    ) {
      throw new Error(
        `Invalid database shape in ${this.filePath}. Expected { orders: [], products: [] }.`,
      );
    }

    if (parsed.version !== undefined && parsed.version !== DB_VERSION) {
      throw new Error(
        `Database version ${parsed.version} is not supported by this app (expected ${DB_VERSION}).`,
      );
    }

    this.data = {
      version: DB_VERSION,
      orders: parsed.orders,
      products: parsed.products,
    };

    this.data.orders.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return this;
  }

  #persistFile() {
    if (!this.filePath) return Promise.resolve();
    const snapshot = JSON.stringify(this.data);
    const task = this.writeChain.then(() => writeAtomic(this.filePath, snapshot));
    this.writeChain = task.catch(() => {});
    return task;
  }

  async close() {
    if (this.usePostgres && this.pool) {
      await this.pool.end();
      return;
    }
    await this.writeChain;
  }

  listOrders() {
    return this.data.orders.slice();
  }

  findOrderByExternalId(externalId) {
    if (!externalId) return null;
    return this.data.orders.find((order) => order.externalId === externalId) ?? null;
  }

  async createOrder(input) {
    if (input.externalId) {
      const existing = this.findOrderByExternalId(input.externalId);
      if (existing) return { order: existing, duplicate: true };
    }

    const now = new Date().toISOString();
    const order = {
      id: `ord_${crypto.randomUUID()}`,
      externalId: input.externalId ?? null,
      customerName: input.customerName,
      phone: input.phone,
      wilaya: input.wilaya,
      wilayaCode: input.wilayaCode,
      productId: input.productId ?? null,
      product: input.product,
      unitPrice: input.unitPrice,
      quantity: input.quantity,
      total: input.total,
      source: input.source,
      notes: input.notes ?? null,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    if (this.usePostgres) {
      const res = await this.pool.query(
        `INSERT INTO orders (
          id, external_id, customer_name, phone, wilaya, wilaya_code,
          product_id, product, unit_price, quantity, total, source, notes,
          status, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (external_id) DO NOTHING
        RETURNING *`,
        [
          order.id,
          order.externalId,
          order.customerName,
          order.phone,
          order.wilaya,
          order.wilayaCode,
          order.productId,
          order.product,
          order.unitPrice,
          order.quantity,
          order.total,
          order.source,
          order.notes,
          order.status,
          order.createdAt,
          order.updatedAt,
        ],
      );

      if (res.rowCount === 0 && order.externalId) {
        const existingRes = await this.pool.query(
          'SELECT * FROM orders WHERE external_id = $1 LIMIT 1',
          [order.externalId],
        );
        const existing = existingRes.rows[0] ? mapOrderRow(existingRes.rows[0]) : null;
        if (existing) return { order: existing, duplicate: true };
      }

      const saved = res.rows[0] ? mapOrderRow(res.rows[0]) : order;
      this.data.orders.unshift(saved);
      this.emit('order.created', saved);
      return { order: saved, duplicate: false };
    }

    this.data.orders.unshift(order);
    await this.#persistFile();
    this.emit('order.created', order);
    return { order, duplicate: false };
  }

  async updateOrderStatus(id, status) {
    const order = this.data.orders.find((item) => item.id === id);
    if (!order) return null;
    if (order.status === status) return order;

    const updatedAt = new Date().toISOString();

    if (this.usePostgres) {
      const res = await this.pool.query(
        'UPDATE orders SET status = $1, updated_at = $2 WHERE id = $3 RETURNING *',
        [status, updatedAt, id],
      );
      if (!res.rows[0]) return null;
      const updated = mapOrderRow(res.rows[0]);
      Object.assign(order, updated);
      this.emit('order.updated', updated);
      return updated;
    }

    order.status = status;
    order.updatedAt = updatedAt;
    await this.#persistFile();
    this.emit('order.updated', order);
    return order;
  }

  listProducts() {
    return this.data.products
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  getProduct(id) {
    return this.data.products.find((product) => product.id === id) ?? null;
  }

  async createProduct(input) {
    const now = new Date().toISOString();
    const product = {
      id: `prd_${crypto.randomUUID()}`,
      name: input.name,
      price: input.price,
      active: input.active,
      createdAt: now,
      updatedAt: now,
    };

    if (this.usePostgres) {
      const res = await this.pool.query(
        `INSERT INTO products (id, name, price, active, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [product.id, product.name, product.price, product.active, product.createdAt, product.updatedAt],
      );
      const saved = res.rows[0] ? mapProductRow(res.rows[0]) : product;
      this.data.products.push(saved);
      this.emit('product.created', saved);
      return saved;
    }

    this.data.products.push(product);
    await this.#persistFile();
    this.emit('product.created', product);
    return product;
  }

  async updateProduct(id, patch) {
    const product = this.getProduct(id);
    if (!product) return null;

    const updatedAt = new Date().toISOString();
    const merged = { ...product, ...patch, updatedAt };

    if (this.usePostgres) {
      const res = await this.pool.query(
        `UPDATE products
         SET name = $1, price = $2, active = $3, updated_at = $4
         WHERE id = $5
         RETURNING *`,
        [merged.name, merged.price, merged.active, merged.updatedAt, id],
      );
      if (!res.rows[0]) return null;
      const updated = mapProductRow(res.rows[0]);
      Object.assign(product, updated);
      this.emit('product.updated', updated);
      return updated;
    }

    Object.assign(product, merged);
    await this.#persistFile();
    this.emit('product.updated', product);
    return product;
  }

  async deleteProduct(id) {
    const index = this.data.products.findIndex((product) => product.id === id);
    if (index === -1) return null;

    if (this.usePostgres) {
      const res = await this.pool.query('DELETE FROM products WHERE id = $1 RETURNING *', [id]);
      if (!res.rows[0]) return null;
      const [deletedLocal] = this.data.products.splice(index, 1);
      const deleted = mapProductRow(res.rows[0]) ?? deletedLocal;
      this.emit('product.deleted', deleted);
      return deleted;
    }

    const [product] = this.data.products.splice(index, 1);
    await this.#persistFile();
    this.emit('product.deleted', product);
    return product;
  }
}
