#!/usr/bin/env node
/**
 * Demo seeder.
 *
 * `npm run seed`          → replace the local database with a realistic demo
 * `npm run seed -- --empty` → start with an empty store
 *
 * This never runs against production unless --force is passed. Stop the server
 * before seeding; it keeps its dataset in memory.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../src/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));

loadDotEnv();

if (process.env.NODE_ENV === 'production' && !args.has('--force')) {
  console.error('Refusing to overwrite production data. Re-run with --force if you are sure.');
  process.exit(1);
}

const dataDir = path.isAbsolute(process.env.DATA_DIR || '')
  ? process.env.DATA_DIR
  : path.resolve(ROOT, process.env.DATA_DIR || 'data');
const file = path.join(dataDir, 'db.json');

const now = Date.now();
const hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();

const productSeed = [
  ['prd_demo_tote', 'Tote bag en cuir', 6500, true],
  ['prd_demo_sac', 'Sac à main Nour', 8900, true],
  ['prd_demo_abaya', 'Ensemble abaya Sahar', 12500, true],
  ['prd_demo_miel', 'Miel de jujubier 500g', 3800, true],
  ['prd_demo_bougie', 'Bougie Figuier', 2200, true],
  ['prd_demo_coffret', 'Coffret soin visage', 5400, false],
];

const products = productSeed.map(([id, name, price, active], index) => ({
  id,
  name,
  price,
  active,
  createdAt: hoursAgo(24 * (30 - index)),
  updatedAt: hoursAgo(24 * (8 - index)),
}));

const orderSeed = [
  {
    customerName: 'Amina Benali',
    phone: '+213551234567',
    wilaya: 'Alger',
    wilayaCode: 16,
    productIndex: 0,
    quantity: 1,
    status: 'pending',
    source: 'whatsapp',
    createdHours: 1,
    notes: 'Livraison après 17h, s’il vous plaît.',
    externalId: 'demo-1001',
  },
  {
    customerName: 'Yasmine Kaci',
    phone: '+213661988442',
    wilaya: 'Oran',
    wilayaCode: 31,
    productIndex: 1,
    quantity: 1,
    status: 'confirmed',
    source: 'instagram',
    createdHours: 3,
    notes: null,
    externalId: 'demo-1002',
  },
  {
    customerName: 'Lina Cherif',
    phone: '+213770554112',
    wilaya: 'Constantine',
    wilayaCode: 25,
    productIndex: 2,
    quantity: 1,
    status: 'confirmed',
    source: 'whatsapp',
    createdHours: 7,
    notes: 'Couleur noire.',
    externalId: 'demo-1003',
  },
  {
    customerName: 'Meriem Haddad',
    phone: '+213550881290',
    wilaya: 'Tizi Ouzou',
    wilayaCode: 15,
    productIndex: 3,
    quantity: 2,
    status: 'pending',
    source: 'instagram',
    createdHours: 10,
    notes: null,
    externalId: 'demo-1004',
  },
  {
    customerName: 'Sara Bouzid',
    phone: '+213699443127',
    wilaya: 'Annaba',
    wilayaCode: 23,
    productIndex: 4,
    quantity: 3,
    status: 'shipped',
    source: 'whatsapp',
    createdHours: 31,
    notes: null,
    externalId: 'demo-1005',
  },
  {
    customerName: 'Nour El Houda',
    phone: '+213555771230',
    wilaya: 'Sétif',
    wilayaCode: 19,
    productIndex: 5,
    quantity: 1,
    status: 'shipped',
    source: 'instagram',
    createdHours: 52,
    notes: 'Cadeau — pas de facture dans le colis.',
    externalId: 'demo-1006',
  },
  {
    customerName: 'Imane Ziani',
    phone: '+213771208845',
    wilaya: 'Blida',
    wilayaCode: 9,
    productIndex: 1,
    quantity: 1,
    status: 'pending',
    source: 'whatsapp',
    createdHours: 2,
    notes: null,
    externalId: 'demo-1007',
  },
  {
    customerName: 'Khadija Mansouri',
    phone: '+213662334455',
    wilaya: 'Béjaïa',
    wilayaCode: 6,
    productIndex: 0,
    quantity: 1,
    status: 'shipped',
    source: 'whatsapp',
    createdHours: 24 * 6,
    notes: null,
    externalId: 'demo-1008',
  },
  {
    customerName: 'Rania Belaid',
    phone: '+213549887766',
    wilaya: 'Oran',
    wilayaCode: 31,
    productIndex: 3,
    quantity: 1,
    status: 'confirmed',
    source: 'instagram',
    createdHours: 24 * 3,
    notes: null,
    externalId: 'demo-1009',
  },
];

const orders = orderSeed.map(
  (
    {
      customerName,
      phone,
      wilaya,
      wilayaCode,
      productIndex,
      quantity,
      status,
      source,
      createdHours,
      notes,
      externalId,
    },
    index,
  ) => {
    const product = products[productIndex];
    return {
      id: `ord_demo_${String(index + 1).padStart(4, '0')}`,
      externalId,
      customerName,
      phone,
      wilaya,
      wilayaCode,
      productId: product.id,
      product: product.name,
      unitPrice: product.price,
      quantity,
      total: product.price * quantity,
      source,
      notes,
      status,
      createdAt: hoursAgo(createdHours),
      updatedAt: hoursAgo(Math.max(0, createdHours - (status === 'pending' ? 0 : 4))),
    };
  },
);

const empty = args.has('--empty');
const db = {
  version: 1,
  orders: empty ? [] : orders,
  products: empty ? [] : products,
};

await fs.mkdir(dataDir, { recursive: true });
await fs.writeFile(file, JSON.stringify(db), { encoding: 'utf8', mode: 0o600 });

console.log(
  empty
    ? `Empty store written to ${file}`
    : `Demo data written to ${file} (${orders.length} orders, ${products.length} products)`,
);
console.log('Restart the server if it is already running.');
