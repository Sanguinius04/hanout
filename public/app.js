/* ---------------------------------------------------------------------------
   Hanout dashboard — vanilla ES modules, no runtime dependencies.
   The server is the source of truth; SSE keeps this tab in sync.
   --------------------------------------------------------------------------- */

const STATUS_LABELS = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  shipped: 'Shipped',
};

const SOURCE_LABELS = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  other: 'Other',
};

const MAX_PRICE = 10_000_000;
const priceFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const absoluteDateFormatter = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const shortDateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
});
const todayFormatter = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const $ = (selector, root = document) => root.querySelector(selector);

const els = {
  loadError: $('#load-error'),
  retryBtn: $('#retry-btn'),

  ordersView: $('#view-orders'),
  catalogView: $('#view-catalog'),
  ordersTitle: $('#orders-title'),
  catalogTitle: $('#catalog-title'),
  navLinks: document.querySelectorAll('.nav-link[data-view-link]'),
  ordersNavLink: $('.nav-link[data-view-link="orders"]'),
  navOrderCount: $('#nav-order-count'),

  livePill: $('#live-pill'),
  liveLabel: $('#live-label'),
  todayLabel: $('#today-label'),

  statPending: $('#stat-pending'),
  statRevenue: $('#stat-revenue'),
  statToday: $('#stat-today'),

  ordersSummary: $('#orders-summary'),
  orderSearch: $('#order-search'),
  filters: $('.filters'),
  ordersTable: $('#orders-table'),
  ordersBody: $('#orders-body'),
  ordersEmpty: $('#orders-empty'),
  ordersEmptyTitle: $('#orders-empty-title'),
  ordersEmptyText: $('#orders-empty-text'),
  clearFilters: $('#clear-filters'),

  addProductBtn: $('#add-product-btn'),
  productsSummary: $('#products-summary'),
  productSearch: $('#product-search'),
  productsTable: $('#products-table'),
  productsBody: $('#products-body'),
  productsEmpty: $('#products-empty'),
  productsEmptyTitle: $('#products-empty-title'),
  productsEmptyText: $('#products-empty-text'),
  emptyAddProductBtn: $('#empty-add-product-btn'),
  clearProductSearch: $('#clear-product-search'),

  productDialog: $('#product-dialog'),
  productForm: $('#product-form'),
  productDialogTitle: $('#product-dialog-title'),
  productDialogSub: $('#product-dialog-sub'),
  productName: $('#product-name'),
  productPrice: $('#product-price'),
  productActive: $('#product-active'),
  productFormError: $('#product-form-error'),
  productSubmit: $('#product-submit'),

  confirmDialog: $('#confirm-dialog'),
  confirmText: $('#confirm-text'),
  confirmDeleteBtn: $('#confirm-delete-btn'),

  toastRegion: $('#toast-region'),
  orderTemplate: $('#order-row-template'),
  productTemplate: $('#product-row-template'),
};

const state = {
  orders: [],
  products: [],
  filter: 'all',
  orderQuery: '',
  productQuery: '',
  view: 'orders',
  loaded: false,
  editingProductId: null,
  deletingProductId: null,
};

let loadingPromise = null;
let eventSource = null;
let hasConnected = false;
let pollingTimer = null;
let orderSearchTimer = null;
let productSearchTimer = null;
let toastTimer = null;
let submitLabel = 'Save product';
let deleteLabel = 'Delete product';

/* ---------------------------------------------------------------------------
   Small utilities
   --------------------------------------------------------------------------- */

function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatMoney(value) {
  return `${priceFormatter.format(Number(value) || 0)} DA`;
}

function formatPhone(e164) {
  const digits = String(e164 ?? '').replace(/\D/g, '');
  if (digits.startsWith('213')) {
    const local = digits.slice(3);
    if (local.length === 9) {
      return `+213 ${local.slice(0, 3)} ${local.slice(3, 5)} ${local.slice(5, 7)} ${local.slice(7)}`;
    }
    if (local.length === 8) {
      return `+213 ${local.slice(0, 2)} ${local.slice(2, 4)} ${local.slice(4, 6)} ${local.slice(6)}`;
    }
  }
  return `+${digits}`;
}

function initials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function colorIndex(value) {
  const text = String(value ?? '');
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash % 6;
}

function relativeTime(iso) {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '—';

  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 45) return 'Just now';
  if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`;
  return shortDateFormatter.format(new Date(time));
}

function setTime(element, iso) {
  if (!element) return;
  const date = new Date(iso);
  const valid = Number.isFinite(date.getTime());
  element.dateTime = valid ? date.toISOString() : '';
  element.title = valid ? absoluteDateFormatter.format(date) : '';
  element.textContent = relativeTime(iso);
  element.dataset.time = iso || '';
}

function refreshTimes() {
  for (const element of document.querySelectorAll('time[data-time]')) {
    const iso = element.dataset.time;
    if (!iso) continue;
    element.textContent = relativeTime(iso);
  }
}

function setTodayLabel() {
  if (els.todayLabel) els.todayLabel.textContent = todayFormatter.format(new Date());
}

function focusElement(element) {
  if (!element) return;
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
}

function isEditableTarget(target) {
  return (
    target instanceof Element &&
    (target.closest('input, textarea, select, [contenteditable="true"]') !== null ||
      target.closest('dialog[open]') !== null)
  );
}

/* ---------------------------------------------------------------------------
   API + load
   --------------------------------------------------------------------------- */

class ApiError extends Error {
  constructor(message, meta = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = meta.status;
    this.code = meta.code;
    this.fields = meta.fields;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    headers['X-Requested-With'] = 'hanout-dashboard';
  }

  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // The error below is more useful than a JSON parse error.
  }

  if (!response.ok || !payload || payload.ok !== true) {
    throw new ApiError(payload?.error?.message || `Request failed (${response.status}).`, {
      status: response.status,
      code: payload?.error?.code,
      fields: payload?.error?.fields,
    });
  }

  return payload;
}

function showLoadError() {
  els.loadError.hidden = false;
}

function hideLoadError() {
  els.loadError.hidden = true;
}

function sortProducts() {
  state.products.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

async function loadData({ quiet = false } = {}) {
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    try {
      const [ordersPayload, productsPayload] = await Promise.all([
        api('/api/orders'),
        api('/api/products'),
      ]);

      state.orders = Array.isArray(ordersPayload.orders) ? ordersPayload.orders : [];
      state.products = Array.isArray(productsPayload.products) ? productsPayload.products : [];
      state.loaded = true;
      sortProducts();
      hideLoadError();
      renderAll();
      return true;
    } catch (error) {
      console.error('Unable to load dashboard data:', error);
      if (!quiet || !state.loaded) showLoadError();
      return false;
    } finally {
      loadingPromise = null;
    }
  })();

  return loadingPromise;
}

/* ---------------------------------------------------------------------------
   Rendering
   --------------------------------------------------------------------------- */

function renderAll() {
  renderStats();
  renderOrderMeta();
  renderOrders();
  renderProducts();
}

function renderStats() {
  if (!state.loaded) return;

  const pending = state.orders.filter((order) => order.status === 'pending').length;
  const revenue = state.orders
    .filter((order) => order.status === 'confirmed' || order.status === 'shipped')
    .reduce((sum, order) => sum + (Number(order.total) || 0), 0);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const today = state.orders.filter((order) => {
    const created = new Date(order.createdAt).getTime();
    return Number.isFinite(created) && created >= startOfToday.getTime();
  }).length;

  els.statPending.textContent = String(pending);
  els.statRevenue.textContent = formatMoney(revenue);
  els.statRevenue.title = formatMoney(revenue);
  els.statToday.textContent = String(today);
}

function renderOrderMeta() {
  if (!state.loaded) return;

  const counts = {
    all: state.orders.length,
    pending: 0,
    confirmed: 0,
    shipped: 0,
  };

  for (const order of state.orders) {
    if (counts[order.status] !== undefined) counts[order.status] += 1;
  }

  for (const element of document.querySelectorAll('.filter-count[data-count]')) {
    element.textContent = String(counts[element.dataset.count] ?? 0);
  }

  for (const button of document.querySelectorAll('.filter-btn[data-filter]')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
  }

  const pending = counts.pending;
  els.ordersSummary.textContent =
    counts.all === 0 ? '0 orders' : `${pluralize(counts.all, 'order')} · ${pending} pending`;

  if (els.navOrderCount) {
    els.navOrderCount.textContent = String(pending);
    els.navOrderCount.hidden = pending === 0;
  }
  if (els.ordersNavLink) {
    els.ordersNavLink.setAttribute(
      'aria-label',
      pending > 0 ? `Orders, ${pending} pending` : 'Orders',
    );
  }
}

function orderMatches(order, query) {
  if (!query) return true;

  const haystack = fold(
    `${order.customerName ?? ''} ${order.phone ?? ''} ${order.product ?? ''} ${
      order.wilaya ?? ''
    } ${order.notes ?? ''}`,
  );
  if (haystack.includes(query)) return true;

  const queryDigits = query.replace(/\D/g, '');
  if (queryDigits.length >= 3) {
    const digits = String(order.phone ?? '').replace(/\D/g, '');
    const local = digits.replace(/^213/, '0');
    return digits.includes(queryDigits) || local.includes(queryDigits);
  }

  return false;
}

function createOrderRow(order) {
  const fragment = els.orderTemplate.content.cloneNode(true);
  const row = fragment.querySelector('tr');
  row.dataset.orderId = order.id;

  const avatar = row.querySelector('[data-avatar]');
  avatar.classList.add(`avatar-c${colorIndex(order.customerName)}`);
  avatar.textContent = initials(order.customerName);

  row.querySelector('[data-name]').textContent = order.customerName;

  const source = SOURCE_LABELS[order.source] ? order.source : 'other';
  const sourceEl = row.querySelector('[data-source]');
  sourceEl.dataset.source = source;
  row.querySelector('[data-source-label]').textContent = SOURCE_LABELS[source];

  setTime(row.querySelector('[data-time]'), order.createdAt);

  const phoneLink = row.querySelector('[data-phone]');
  const formattedPhone = formatPhone(order.phone);
  const phoneLabel = `Message ${formattedPhone} on WhatsApp (${order.customerName})`;
  phoneLink.textContent = formattedPhone;
  phoneLink.href = `https://wa.me/${String(order.phone ?? '').replace(/\D/g, '')}`;
  phoneLink.setAttribute('aria-label', phoneLabel);
  phoneLink.title = phoneLabel;

  row.querySelector('[data-wilaya]').textContent = order.wilaya;
  row.querySelector('[data-product]').textContent = order.product;

  const qty = row.querySelector('[data-qty]');
  if (Number(order.quantity) > 1) {
    qty.textContent = `× ${order.quantity}`;
    qty.hidden = false;
  }

  const total = row.querySelector('[data-total]');
  total.textContent = formatMoney(order.total);
  if (Number(order.quantity) > 1) {
    total.title = `${order.quantity} × ${formatMoney(order.unitPrice)}`;
  }

  const select = row.querySelector('[data-status]');
  const status = STATUS_LABELS[order.status] ? order.status : 'pending';
  select.value = status;
  select.dataset.status = status;
  select.dataset.orderId = order.id;
  select.setAttribute('aria-label', `Status for ${order.customerName}`);

  if (order.notes) row.title = `Note: ${order.notes}`;

  return fragment;
}

function renderOrders({ flashId = null } = {}) {
  if (!state.loaded) return;

  const active = document.activeElement;
  const focusedOrderId =
    active instanceof HTMLElement && active.classList.contains('status-select')
      ? active.dataset.orderId
      : null;

  const query = fold(state.orderQuery.trim());
  const visible = state.orders.filter((order) => {
    if (state.filter !== 'all' && order.status !== state.filter) return false;
    return orderMatches(order, query);
  });

  const fragment = document.createDocumentFragment();
  for (const order of visible) fragment.append(createOrderRow(order));
  els.ordersBody.replaceChildren(fragment);

  const hasOrders = visible.length > 0;
  els.ordersTable.hidden = !hasOrders;
  els.ordersEmpty.hidden = hasOrders;
  els.ordersTable.setAttribute('aria-busy', 'false');

  if (!hasOrders) {
    const filtering = state.filter !== 'all' || state.orderQuery.trim() !== '';
    els.ordersEmptyTitle.textContent =
      state.orders.length === 0 ? 'No orders yet' : 'No matching orders';
    els.ordersEmptyText.textContent =
      state.orders.length === 0
        ? 'Orders captured by your WhatsApp and Instagram bot will appear here in real time.'
        : 'Try another search or choose a different status filter.';
    els.clearFilters.hidden = !filtering;
  }

  if (focusedOrderId) {
    focusElement(
      els.ordersBody.querySelector(
        `.status-select[data-order-id="${CSS.escape(focusedOrderId)}"]`,
      ),
    );
  }

  if (flashId) {
    const row = els.ordersBody.querySelector(`tr[data-order-id="${CSS.escape(flashId)}"]`);
    if (row) {
      row.classList.add('row-flash');
      const clear = () => row.classList.remove('row-flash');
      row.addEventListener('animationend', clear, { once: true });
      setTimeout(clear, 2000);
    }
  }
}

function createProductRow(product) {
  const fragment = els.productTemplate.content.cloneNode(true);
  const row = fragment.querySelector('tr');
  row.dataset.productId = product.id;
  row.dataset.productName = product.name;

  const name = row.querySelector('[data-name]');
  name.textContent = product.name;
  name.title = product.name;

  const thumb = row.querySelector('[data-thumb]');
  thumb.classList.add(`thumb-c${colorIndex(product.name)}`);
  thumb.textContent = String(product.name).trim().slice(0, 1).toUpperCase() || '?';

  row.querySelector('[data-price]').textContent = formatMoney(product.price);
  setTime(row.querySelector('[data-time]'), product.updatedAt);

  const active = row.querySelector('[data-active]');
  active.checked = Boolean(product.active);
  active.setAttribute('aria-label', `${product.name} available for orders`);

  row.querySelector('[data-state]').textContent = product.active ? 'Active' : 'Hidden';

  const edit = row.querySelector('[data-action="edit"]');
  edit.dataset.productId = product.id;
  edit.setAttribute('aria-label', `Edit ${product.name}`);

  const remove = row.querySelector('[data-action="delete"]');
  remove.dataset.productId = product.id;
  remove.setAttribute('aria-label', `Delete ${product.name}`);

  return fragment;
}

function renderProducts() {
  if (!state.loaded) return;

  const query = fold(state.productQuery.trim());
  const visible = state.products.filter((product) => {
    if (!query) return true;
    return fold(product.name).includes(query);
  });

  const fragment = document.createDocumentFragment();
  for (const product of visible) fragment.append(createProductRow(product));
  els.productsBody.replaceChildren(fragment);
  els.productsTable.setAttribute('aria-busy', 'false');

  const hasProducts = visible.length > 0;
  els.productsTable.hidden = !hasProducts;
  els.productsEmpty.hidden = hasProducts;

  renderProductsSummary();

  if (!hasProducts) {
    const searching = state.products.length > 0;
    els.productsEmptyTitle.textContent =
      state.products.length === 0 ? 'Your catalog is empty' : 'No matching products';
    els.productsEmptyText.textContent =
      state.products.length === 0
        ? 'Add your products and prices so incoming orders can be matched automatically.'
        : 'Try a different product name.';
    els.emptyAddProductBtn.hidden = searching;
    els.clearProductSearch.hidden = !searching;
  }
}

/* ---------------------------------------------------------------------------
   Realtime updates
   --------------------------------------------------------------------------- */

function setLive(stateName, label) {
  els.livePill.dataset.state = stateName;
  els.liveLabel.textContent =
    label ?? (stateName === 'live' ? 'Live' : stateName === 'connecting' ? 'Connecting' : 'Offline');
}

function upsertOrder(order) {
  const index = state.orders.findIndex((item) => item.id === order.id);
  if (index === -1) state.orders.unshift(order);
  else state.orders[index] = order;
}

function upsertProduct(product) {
  const index = state.products.findIndex((item) => item.id === product.id);
  if (index === -1) state.products.push(product);
  else state.products[index] = product;
  sortProducts();
}

function handleRealtime(event) {
  if (!state.loaded) return;

  switch (event.type) {
    case 'order.created': {
      const existed = state.orders.some((order) => order.id === event.order.id);
      upsertOrder(event.order);
      renderStats();
      renderOrderMeta();
      renderOrders({ flashId: state.view === 'orders' ? event.order.id : null });

      if (!existed) {
        const needsAction =
          state.view !== 'orders' || state.filter !== 'all' || state.orderQuery.trim() !== '';
        showToast({
          tone: 'success',
          title: `New order · ${formatMoney(event.order.total)}`,
          message: `${event.order.customerName} · ${event.order.product}`,
          actionLabel: needsAction ? 'View' : undefined,
          onAction: needsAction
            ? () => {
                state.filter = 'all';
                state.orderQuery = '';
                els.orderSearch.value = '';
                renderOrderMeta();
                setView('orders');
                renderOrders({ flashId: event.order.id });
              }
            : undefined,
        });
      }
      break;
    }

    case 'order.updated': {
      upsertOrder(event.order);
      renderStats();
      renderOrderMeta();
      renderOrders();
      break;
    }

    case 'product.created':
    case 'product.updated': {
      upsertProduct(event.product);
      renderProducts();
      break;
    }

    case 'product.deleted': {
      state.products = state.products.filter((product) => product.id !== event.productId);
      renderProducts();
      break;
    }

    default:
      break;
  }
}

function connectEvents() {
  if (!('EventSource' in window)) {
    // Extremely old browsers: keep the dashboard serviceable with light polling.
    setLive('connecting', 'Polling');
    pollingTimer = setInterval(() => loadData({ quiet: state.loaded }), 20_000);
    return;
  }

  eventSource = new EventSource('/api/events');

  eventSource.addEventListener('open', () => {
    const reconnected = hasConnected;
    hasConnected = true;
    setLive('live');
    if (reconnected || !state.loaded) loadData({ quiet: state.loaded });
  });

  eventSource.addEventListener('message', (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    handleRealtime(payload);
  });

  eventSource.addEventListener('error', () => {
    setLive('offline');
  });
}

/* ---------------------------------------------------------------------------
   Navigation
   --------------------------------------------------------------------------- */

function viewFromLocation() {
  return window.location.hash === '#catalog' ? 'catalog' : 'orders';
}

function setView(view, { push = true, focus = true } = {}) {
  const next = view === 'catalog' ? 'catalog' : 'orders';
  state.view = next;

  els.ordersView.hidden = next !== 'orders';
  els.catalogView.hidden = next !== 'catalog';

  for (const link of els.navLinks) {
    if (link.dataset.viewLink === next) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  document.title = `${next === 'catalog' ? 'Catalog' : 'Orders'} · Hanout`;

  if (push && window.location.hash !== `#${next}`) {
    window.history.pushState({ view: next }, '', `#${next}`);
  }

  if (focus) {
    focusElement(next === 'catalog' ? els.catalogTitle : els.ordersTitle);
    window.scrollTo(0, 0);
  }
}

/* ---------------------------------------------------------------------------
   Toasts
   --------------------------------------------------------------------------- */

function showToast({ title, message = '', tone = 'info', actionLabel, onAction }) {
  clearTimeout(toastTimer);

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.tone = tone;

  const icon = document.createElement('span');
  icon.className = 'toast-icon';
  icon.setAttribute('aria-hidden', 'true');
  const iconId = tone === 'error' ? 'alert' : tone === 'success' ? 'check' : 'inbox';
  icon.innerHTML = `<svg class="icon"><use href="#i-${iconId}"></use></svg>`;

  const content = document.createElement('div');
  content.className = 'toast-content';

  const titleEl = document.createElement('p');
  titleEl.className = 'toast-title';
  titleEl.textContent = title;
  content.append(titleEl);

  if (message) {
    const messageEl = document.createElement('p');
    messageEl.className = 'toast-message';
    messageEl.textContent = message;
    content.append(messageEl);
  }

  const close = document.createElement('button');
  close.className = 'toast-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.innerHTML = '<svg class="icon"><use href="#i-x"></use></svg>';

  const remove = () => {
    clearTimeout(toastTimer);
    toast.remove();
  };

  if (actionLabel && typeof onAction === 'function') {
    const action = document.createElement('button');
    action.className = 'toast-action';
    action.type = 'button';
    action.textContent = actionLabel;
    action.addEventListener('click', () => {
      remove();
      onAction();
    });
    content.append(action);
  }

  close.addEventListener('click', remove);
  toast.append(icon, content, close);
  els.toastRegion.replaceChildren(toast);

  toastTimer = setTimeout(remove, tone === 'error' ? 7000 : 5000);
}

/* ---------------------------------------------------------------------------
   Product dialogs
   --------------------------------------------------------------------------- */

function setProductFormError(message) {
  els.productFormError.textContent = message;
  els.productFormError.hidden = false;
}

function clearProductFormError() {
  els.productFormError.textContent = '';
  els.productFormError.hidden = true;
}

function setProductFormBusy(busy) {
  els.productSubmit.disabled = busy;
  els.productSubmit.textContent = busy ? 'Saving…' : submitLabel;
}

function openProductDialog(product = null) {
  state.editingProductId = product?.id ?? null;
  submitLabel = product ? 'Save changes' : 'Add product';

  els.productForm.reset();
  clearProductFormError();
  els.productName.value = product?.name ?? '';
  els.productPrice.value = product ? String(product.price) : '';
  els.productActive.checked = product ? Boolean(product.active) : true;

  els.productDialogTitle.textContent = product ? 'Edit product' : 'New product';
  els.productDialogSub.textContent = product
    ? 'Update the name, price or availability of this product.'
    : 'Add a product so orders can be priced automatically.';
  els.productSubmit.textContent = submitLabel;
  els.productSubmit.disabled = false;

  els.productDialog.showModal();
  requestAnimationFrame(() => {
    els.productName.focus();
    els.productName.select();
  });
}

function closeProductDialog() {
  els.productDialog.close();
}

function parseFormPrice(raw) {
  const normalized = String(raw).trim().replace(/[\s,\u00a0\u202f\u066c]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_PRICE) return null;
  return amount;
}

async function submitProductForm(event) {
  event.preventDefault();
  clearProductFormError();

  const name = els.productName.value.trim();
  if (name.length < 2 || name.length > 100) {
    setProductFormError('Product name must be between 2 and 100 characters.');
    els.productName.focus();
    return;
  }

  const price = parseFormPrice(els.productPrice.value);
  if (price === null) {
    setProductFormError('Enter a whole price in DZD, for example 4500 or 4 500.');
    els.productPrice.focus();
    return;
  }

  const wasEditing = Boolean(state.editingProductId);
  const payload = { name, price, active: els.productActive.checked };

  setProductFormBusy(true);

  try {
    const result = await api(
      wasEditing ? `/api/products/${state.editingProductId}` : '/api/products',
      { method: wasEditing ? 'PATCH' : 'POST', body: payload },
    );

    upsertProduct(result.product);
    renderProducts();
    closeProductDialog();
    showToast({
      tone: 'success',
      title: wasEditing ? 'Product updated' : 'Product added',
      message: result.product.name,
    });
  } catch (error) {
    setProductFormError(error.message);
    if (error.fields?.name) els.productName.focus();
    else if (error.fields?.price) els.productPrice.focus();
  } finally {
    setProductFormBusy(false);
  }
}

function openDeleteDialog(product) {
  state.deletingProductId = product.id;
  deleteLabel = 'Delete product';
  els.confirmText.textContent = `“${product.name}” will be removed from your catalog. Past orders are not affected.`;
  els.confirmDeleteBtn.textContent = deleteLabel;
  els.confirmDeleteBtn.disabled = false;
  els.confirmDialog.showModal();
}

async function confirmDeleteProduct() {
  const id = state.deletingProductId;
  if (!id) return;

  els.confirmDeleteBtn.disabled = true;
  els.confirmDeleteBtn.textContent = 'Deleting…';

  try {
    await api(`/api/products/${id}`, { method: 'DELETE' });
    state.products = state.products.filter((product) => product.id !== id);
    renderProducts();
    els.confirmDialog.close();
    showToast({ tone: 'success', title: 'Product deleted' });
    focusElement(els.addProductBtn);
  } catch (error) {
    showToast({ tone: 'error', title: "Couldn't delete product", message: error.message });
  } finally {
    els.confirmDeleteBtn.disabled = false;
    els.confirmDeleteBtn.textContent = deleteLabel;
  }
}

/* ---------------------------------------------------------------------------
   Orders actions
   --------------------------------------------------------------------------- */

async function updateOrderStatus(select) {
  const row = select.closest('tr');
  const order = state.orders.find((item) => item.id === row?.dataset.orderId);
  const next = select.value;
  if (!order || !STATUS_LABELS[next] || order.status === next) return;

  const previous = order.status;
  const previousUpdatedAt = order.updatedAt;

  select.disabled = true;
  select.dataset.status = next;
  order.status = next;
  order.updatedAt = new Date().toISOString();
  renderStats();
  renderOrderMeta();

  if (state.filter !== 'all' && state.filter !== next) {
    renderOrders();
    focusElement(
      document.querySelector(`.filter-btn[data-filter="${state.filter}"]`),
    );
  }

  try {
    const result = await api(`/api/orders/${order.id}`, {
      method: 'PATCH',
      body: { status: next },
    });
    upsertOrder(result.order);
    renderOrderMeta();
    renderStats();
  } catch (error) {
    order.status = previous;
    order.updatedAt = previousUpdatedAt;
    renderStats();
    renderOrderMeta();
    renderOrders();
    focusElement(
      els.ordersBody.querySelector(`.status-select[data-order-id="${CSS.escape(order.id)}"]`),
    );
    showToast({ tone: 'error', title: "Couldn't update order", message: error.message });
  } finally {
    if (select.isConnected) select.disabled = false;
  }
}

async function toggleProductActive(input) {
  const row = input.closest('tr');
  const product = state.products.find((item) => item.id === row?.dataset.productId);
  if (!product) return;

  const next = input.checked;
  const previous = product.active;
  product.active = next;

  const stateLabel = row.querySelector('[data-state]');
  stateLabel.textContent = next ? 'Active' : 'Hidden';
  renderProductsSummary();

  input.disabled = true;

  try {
    const result = await api(`/api/products/${product.id}`, {
      method: 'PATCH',
      body: { active: next },
    });
    upsertProduct(result.product);
    renderProductsSummary();
    const time = row.querySelector('[data-time]');
    if (time) setTime(time, result.product.updatedAt);
  } catch (error) {
    product.active = previous;
    input.checked = previous;
    stateLabel.textContent = previous ? 'Active' : 'Hidden';
    renderProductsSummary();
    showToast({ tone: 'error', title: "Couldn't update product", message: error.message });
  } finally {
    input.disabled = false;
  }
}

function renderProductsSummary() {
  const active = state.products.filter((product) => product.active).length;
  els.productsSummary.textContent = `${pluralize(state.products.length, 'product')}${
    state.products.length ? ` · ${active} active` : ''
  }`;
}

/* ---------------------------------------------------------------------------
   Events
   --------------------------------------------------------------------------- */

function bindEvents() {
  for (const link of document.querySelectorAll('[data-view-link]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      setView(link.dataset.viewLink);
    });
  }

  window.addEventListener('popstate', () => {
    setView(viewFromLocation(), { push: false });
  });

  window.addEventListener('hashchange', () => {
    const view = viewFromLocation();
    if (view !== state.view) setView(view, { push: false });
  });

  els.retryBtn.addEventListener('click', async () => {
    els.retryBtn.disabled = true;
    els.retryBtn.textContent = 'Retrying…';
    await loadData();
    els.retryBtn.disabled = false;
    els.retryBtn.textContent = 'Retry';
  });

  els.filters.addEventListener('click', (event) => {
    const button = event.target.closest('.filter-btn[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderOrderMeta();
    renderOrders();
  });

  els.orderSearch.addEventListener('input', () => {
    state.orderQuery = els.orderSearch.value;
    clearTimeout(orderSearchTimer);
    orderSearchTimer = setTimeout(() => renderOrders(), 90);
  });

  els.orderSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.orderSearch.value) {
      event.preventDefault();
      els.orderSearch.value = '';
      state.orderQuery = '';
      renderOrders();
    }
  });

  els.clearFilters.addEventListener('click', () => {
    state.filter = 'all';
    state.orderQuery = '';
    els.orderSearch.value = '';
    renderOrderMeta();
    renderOrders();
    focusElement(els.orderSearch);
  });

  els.ordersBody.addEventListener('change', (event) => {
    const select = event.target.closest('.status-select');
    if (select) updateOrderStatus(select);
  });

  els.productSearch.addEventListener('input', () => {
    state.productQuery = els.productSearch.value;
    clearTimeout(productSearchTimer);
    productSearchTimer = setTimeout(() => renderProducts(), 90);
  });

  els.addProductBtn.addEventListener('click', () => openProductDialog());
  els.emptyAddProductBtn.addEventListener('click', () => openProductDialog());

  els.clearProductSearch.addEventListener('click', () => {
    state.productQuery = '';
    els.productSearch.value = '';
    renderProducts();
    focusElement(els.productSearch);
  });

  els.productsBody.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;

    const product = state.products.find((item) => item.id === button.dataset.productId);
    if (!product) return;

    if (button.dataset.action === 'edit') openProductDialog(product);
    if (button.dataset.action === 'delete') openDeleteDialog(product);
  });

  els.productsBody.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-active]');
    if (input) toggleProductActive(input);
  });

  for (const button of document.querySelectorAll('[data-close-dialog]')) {
    button.addEventListener('click', () => button.closest('dialog')?.close());
  }

  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  els.productForm.addEventListener('submit', submitProductForm);
  els.confirmDeleteBtn.addEventListener('click', confirmDeleteProduct);

  els.confirmDialog.addEventListener('close', () => {
    state.deletingProductId = null;
    els.confirmDeleteBtn.disabled = false;
    els.confirmDeleteBtn.textContent = deleteLabel;
  });

  els.productDialog.addEventListener('close', () => {
    state.editingProductId = null;
    clearProductFormError();
    els.productSubmit.disabled = false;
    els.productSubmit.textContent = submitLabel;
  });

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    event.preventDefault();
    if (state.view !== 'orders') setView('orders');
    focusElement(els.orderSearch);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.loaded) loadData({ quiet: true });
  });

  window.addEventListener('online', () => {
    if (state.loaded) loadData({ quiet: true });
  });

  window.addEventListener('offline', () => setLive('offline'));
}

/* ---------------------------------------------------------------------------
   Boot
   --------------------------------------------------------------------------- */

function init() {
  setTodayLabel();
  setView(viewFromLocation(), { push: false, focus: false });
  bindEvents();
  setLive('connecting');
  renderStats();
  loadData();
  connectEvents();

  setInterval(() => {
    refreshTimes();
    setTodayLabel();
    renderStats();
  }, 60_000);
}

init();
