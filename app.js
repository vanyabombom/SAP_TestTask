'use strict';

const ODATA_BASE_URL = 'https://services.odata.org/V4/Northwind/Northwind.svc/';
const REQUEST_TIMEOUT_MS = 15000;
const VALID_SORTS = new Set(['name-asc', 'price-asc', 'price-desc', 'stock-asc', 'stock-desc']);

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const numberFormatter = new Intl.NumberFormat('en-US');

/**
 * Domain entity representing a warehouse catalog product.
 */
class Product {
  /**
   * @param {object} rawProduct - Product record from Northwind OData.
   * @param {Map<number, string>} categoryMap - Lookup from CategoryID to CategoryName.
   * @param {Map<number, {name: string, country: string}>} supplierMap - Lookup from SupplierID to supplier info.
   */
  constructor(rawProduct, categoryMap, supplierMap) {
    this.id = Number(rawProduct.ProductID);
    this.name = String(rawProduct.ProductName ?? 'Unnamed product');
    this.categoryId = rawProduct.CategoryID != null ? Number(rawProduct.CategoryID) : null;
    this.supplierId = rawProduct.SupplierID != null ? Number(rawProduct.SupplierID) : null;

    this.categoryName = categoryMap.get(this.categoryId) ?? 'Uncategorized';
    const supplier = supplierMap.get(this.supplierId);
    this.supplierName = supplier?.name ?? 'Unknown supplier';
    this.supplierCountry = supplier?.country ?? '';

    this.unitPrice = Number(rawProduct.UnitPrice ?? 0);
    this.unitsInStock = Number(rawProduct.UnitsInStock ?? 0);
    this.unitsOnOrder = Number(rawProduct.UnitsOnOrder ?? 0);
    this.reorderLevel = Number(rawProduct.ReorderLevel ?? 0);
    this.discontinued = Boolean(rawProduct.Discontinued);
  }

  /**
   * Total monetary value of current stock on hand.
   * @returns {number}
   */
  get stockValue() {
    return this.unitPrice * this.unitsInStock;
  }

  /**
   * Active products whose stock has reached or dropped below reorder threshold.
   * @returns {boolean}
   */
  needsReorder() {
    return !this.discontinued && this.unitsInStock <= this.reorderLevel;
  }
}

const state = {
  products: [],
  categories: [],
  searchQuery: '',
  selectedCategory: 'all',
  sortBy: 'name-asc',
  reorderOnly: false,
  isLoading: false,
  hasError: false,
  activeController: null,
};

const elements = {
  syncDot: document.getElementById('sync-dot'),
  syncStatus: document.getElementById('sync-status'),
  refreshBtn: document.getElementById('refresh-btn'),
  retryBtn: document.getElementById('retry-btn'),
  reorderFilterBtn: document.getElementById('reorder-filter-btn'),
  clearFiltersBtn: document.getElementById('clear-filters-btn'),
  emptyResetBtn: document.getElementById('empty-reset-btn'),

  kpiTotalCount: document.getElementById('kpi-total-count'),
  kpiTotalMeta: document.getElementById('kpi-total-meta'),
  kpiReorderCount: document.getElementById('kpi-reorder-count'),
  kpiStockValue: document.getElementById('kpi-stock-value'),

  barOk: document.getElementById('bar-ok'),
  barReorder: document.getElementById('bar-reorder'),
  barDiscontinued: document.getElementById('bar-discontinued'),
  legendOk: document.getElementById('legend-ok'),
  legendReorder: document.getElementById('legend-reorder'),
  legendDiscontinued: document.getElementById('legend-discontinued'),

  searchInput: document.getElementById('search-input'),
  categorySelect: document.getElementById('category-select'),
  sortSelect: document.getElementById('sort-select'),
  resultsAnnouncement: document.getElementById('results-announcement'),

  stateLoading: document.getElementById('state-loading'),
  stateError: document.getElementById('state-error'),
  errorMessage: document.getElementById('error-message'),
  stateEmpty: document.getElementById('state-empty'),
  tableContainer: document.getElementById('table-container'),
  tbody: document.getElementById('products-tbody'),
  sortButtons: document.querySelectorAll('.th-sort-btn'),
  sortHeaders: document.querySelectorAll('th[data-sort-col]'),
};

/**
 * Enable or disable toolbar controls while loading or in an error state.
 * @param {boolean} disabled
 */
function setControlsDisabled(disabled) {
  elements.searchInput.disabled = disabled;
  elements.categorySelect.disabled = disabled;
  elements.sortSelect.disabled = disabled;
  elements.reorderFilterBtn.disabled = disabled;
  elements.clearFiltersBtn.disabled = disabled;
}

/**
 * Restore initial filter state from URL query parameters.
 */
function readStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const query = params.get('q');
  const category = params.get('category');
  const sort = params.get('sort');
  const reorder = params.get('reorder');

  if (query) {
    state.searchQuery = query;
    elements.searchInput.value = query;
  }
  if (category) {
    state.selectedCategory = category;
  }
  if (sort && VALID_SORTS.has(sort)) {
    state.sortBy = sort;
    elements.sortSelect.value = sort;
  }
  if (reorder === '1') {
    state.reorderOnly = true;
  }
  elements.reorderFilterBtn.setAttribute('aria-pressed', String(state.reorderOnly));
}

/**
 * Keep URL query parameters synchronized with active filters without adding history entries.
 */
function syncStateToUrl() {
  const params = new URLSearchParams();
  const trimmedSearch = state.searchQuery.trim();

  if (trimmedSearch !== '') {
    params.set('q', trimmedSearch);
  }
  if (state.selectedCategory !== 'all') {
    params.set('category', state.selectedCategory);
  }
  if (state.sortBy !== 'name-asc') {
    params.set('sort', state.sortBy);
  }
  if (state.reorderOnly) {
    params.set('reorder', '1');
  }

  const queryString = params.toString();
  const targetUrl = queryString ? `${window.location.pathname}?${queryString}` : window.location.pathname;
  window.history.replaceState(null, '', targetUrl);
}

/**
 * Fetch all pages of an OData V4 collection by following @odata.nextLink.
 * @param {string} relativePath
 * @param {AbortSignal} signal
 * @returns {Promise<Array<object>>}
 */
async function fetchAllODataPages(relativePath, signal) {
  const items = [];
  let nextUrl = new URL(relativePath, ODATA_BASE_URL).toString();

  while (nextUrl) {
    const response = await fetch(nextUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });

    if (!response.ok) {
      throw new Error(`OData service returned HTTP ${response.status} (${response.statusText || 'Request failed'}).`);
    }

    const payload = await response.json();
    if (!Array.isArray(payload.value)) {
      throw new Error('Unexpected OData response format: missing value array.');
    }

    items.push(...payload.value);

    const rawNextLink = payload['@odata.nextLink'];
    nextUrl = rawNextLink ? new URL(rawNextLink, ODATA_BASE_URL).toString() : null;
  }

  return items;
}

/**
 * Load products, categories, and suppliers concurrently from Northwind OData V4.
 */
async function loadInventory() {
  if (state.activeController) {
    state.activeController.abort();
  }

  const controller = new AbortController();
  state.activeController = controller;
  const timeoutId = window.setTimeout(() => controller.abort(new Error('timeout')), REQUEST_TIMEOUT_MS);

  setLoadingState(true);

  try {
    const productsQuery =
      'Products?$select=ProductID,ProductName,SupplierID,CategoryID,UnitPrice,UnitsInStock,UnitsOnOrder,ReorderLevel,Discontinued';
    const categoriesQuery = 'Categories?$select=CategoryID,CategoryName';
    const suppliersQuery = 'Suppliers?$select=SupplierID,CompanyName,Country';

    const [rawProducts, rawCategories, rawSuppliers] = await Promise.all([
      fetchAllODataPages(productsQuery, controller.signal),
      fetchAllODataPages(categoriesQuery, controller.signal),
      fetchAllODataPages(suppliersQuery, controller.signal),
    ]);

    const categoryMap = new Map();
    const sortedCategories = [...rawCategories].sort((a, b) =>
      String(a.CategoryName).localeCompare(String(b.CategoryName), 'en')
    );

    for (const category of sortedCategories) {
      categoryMap.set(Number(category.CategoryID), String(category.CategoryName));
    }

    const supplierMap = new Map();
    for (const supplier of rawSuppliers) {
      supplierMap.set(Number(supplier.SupplierID), {
        name: String(supplier.CompanyName),
        country: String(supplier.Country ?? ''),
      });
    }

    state.categories = sortedCategories.map((c) => ({
      id: String(c.CategoryID),
      name: String(c.CategoryName),
    }));
    state.products = rawProducts.map((item) => new Product(item, categoryMap, supplierMap));
    state.hasError = false;
    state.isLoading = false;

    populateCategoryOptions(state.categories);
    render();

    const timeLabel = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
    elements.syncDot.dataset.state = 'live';
    elements.syncStatus.textContent = `Updated ${timeLabel}`;
  } catch (error) {
    if (controller.signal.aborted && error?.message !== 'timeout') {
      return;
    }

    const message =
      error?.message === 'timeout'
        ? 'Request timed out after 15 seconds. Check your internet connection and try again.'
        : error?.message || 'Could not reach the Northwind OData service. Please try again.';

    showErrorState(message);
  } finally {
    window.clearTimeout(timeoutId);
    if (state.activeController === controller) {
      state.activeController = null;
    }
    setLoadingState(false);
  }
}

/**
 * Populate the category filter dropdown while preserving the active selection if valid.
 * @param {Array<{id: string, name: string}>} categories
 */
function populateCategoryOptions(categories) {
  const previous = state.selectedCategory;
  elements.categorySelect.replaceChildren();

  const allOption = document.createElement('option');
  allOption.value = 'all';
  allOption.textContent = 'All categories';
  elements.categorySelect.appendChild(allOption);

  for (const category of categories) {
    const option = document.createElement('option');
    option.value = category.id;
    option.textContent = category.name;
    elements.categorySelect.appendChild(option);
  }

  const stillExists = categories.some((category) => category.id === previous);
  state.selectedCategory = stillExists ? previous : 'all';
  elements.categorySelect.value = state.selectedCategory;
}

/**
 * Filter and sort products according to current UI controls.
 * @returns {Array<Product>}
 */
function getVisibleProducts() {
  const query = state.searchQuery.trim().toLowerCase();

  const filtered = state.products.filter((product) => {
    const matchesCategory =
      state.selectedCategory === 'all' || String(product.categoryId) === state.selectedCategory;
    const matchesSearch = query === '' || product.name.toLowerCase().includes(query);
    const matchesReorder = !state.reorderOnly || product.needsReorder();
    return matchesCategory && matchesSearch && matchesReorder;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (state.sortBy) {
      case 'price-asc':
        return a.unitPrice - b.unitPrice || a.name.localeCompare(b.name, 'en');
      case 'price-desc':
        return b.unitPrice - a.unitPrice || a.name.localeCompare(b.name, 'en');
      case 'stock-asc':
        return a.unitsInStock - b.unitsInStock || a.name.localeCompare(b.name, 'en');
      case 'stock-desc':
        return b.unitsInStock - a.unitsInStock || a.name.localeCompare(b.name, 'en');
      case 'name-asc':
      default:
        return a.name.localeCompare(b.name, 'en');
    }
  });

  return sorted;
}

/**
 * Update KPI tiles and proportional stock health bar from visible Product instances.
 * @param {Array<Product>} visibleProducts
 */
function updateSummary(visibleProducts) {
  const totalCount = visibleProducts.length;
  let reorderCount = 0;
  let discontinuedCount = 0;
  let inStockCount = 0;
  let totalStockValue = 0;

  for (const product of visibleProducts) {
    if (product.needsReorder()) {
      reorderCount += 1;
    } else if (product.discontinued) {
      discontinuedCount += 1;
    } else {
      inStockCount += 1;
    }
    totalStockValue += product.stockValue;
  }

  elements.kpiTotalCount.textContent = numberFormatter.format(totalCount);
  elements.kpiReorderCount.textContent = numberFormatter.format(reorderCount);
  elements.kpiStockValue.textContent = currencyFormatter.format(totalStockValue);

  if (state.products.length === 0) {
    elements.kpiTotalMeta.textContent = 'No products loaded';
  } else if (totalCount === state.products.length) {
    elements.kpiTotalMeta.textContent = 'Full catalog';
  } else {
    elements.kpiTotalMeta.textContent = `of ${numberFormatter.format(state.products.length)} total`;
  }

  const okPct = totalCount > 0 ? (inStockCount / totalCount) * 100 : 0;
  const reorderPct = totalCount > 0 ? (reorderCount / totalCount) * 100 : 0;
  const discontinuedPct = totalCount > 0 ? (discontinuedCount / totalCount) * 100 : 0;

  elements.barOk.style.width = `${okPct}%`;
  elements.barReorder.style.width = `${reorderPct}%`;
  elements.barDiscontinued.style.width = `${discontinuedPct}%`;

  elements.legendOk.textContent = `In stock: ${numberFormatter.format(inStockCount)}`;
  elements.legendReorder.textContent = `Needs reorder: ${numberFormatter.format(reorderCount)}`;
  elements.legendDiscontinued.textContent = `Discontinued: ${numberFormatter.format(discontinuedCount)}`;
  elements.resultsAnnouncement.textContent = `Showing ${numberFormatter.format(totalCount)} products`;
}

/**
 * Create a semantic status element: high-signal tag for reorder, quiet inline status otherwise.
 * @param {Product} product
 * @returns {HTMLSpanElement}
 */
function createStatusTag(product) {
  const status = document.createElement('span');
  const dot = document.createElement('span');
  dot.className = 'status-tag__dot';
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');

  if (product.needsReorder()) {
    status.className = 'status-tag status-tag--reorder';
    label.textContent = 'Needs reorder';
  } else if (product.discontinued) {
    status.className = 'status-tag status-tag--discontinued';
    label.textContent = 'Discontinued';
  } else {
    status.className = 'status-tag status-tag--ok';
    label.textContent = 'In stock';
  }

  status.append(dot, label);
  return status;
}

/**
 * Render table rows using safe DOM element creation.
 * @param {Array<Product>} visibleProducts
 */
function renderTableRows(visibleProducts) {
  const fragment = document.createDocumentFragment();

  for (const product of visibleProducts) {
    const row = document.createElement('tr');
    if (product.needsReorder()) {
      row.classList.add('row--reorder');
    }

    const nameCell = document.createElement('td');
    nameCell.dataset.field = 'name';
    nameCell.dataset.label = 'Product';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'product-cell__name';
    nameSpan.textContent = product.name;
    nameCell.appendChild(nameSpan);

    const categoryCell = document.createElement('td');
    categoryCell.dataset.field = 'category';
    categoryCell.dataset.label = 'Category';
    categoryCell.textContent = product.categoryName;

    const supplierCell = document.createElement('td');
    supplierCell.dataset.field = 'supplier';
    supplierCell.dataset.label = 'Supplier';
    supplierCell.textContent = product.supplierName;

    const priceCell = document.createElement('td');
    priceCell.className = 'col-num';
    priceCell.dataset.field = 'price';
    priceCell.dataset.label = 'Price';
    priceCell.textContent = currencyFormatter.format(product.unitPrice);

    const stockCell = document.createElement('td');
    stockCell.className = 'col-num';
    stockCell.dataset.field = 'stock';
    stockCell.dataset.label = 'Stock';
    const stockValueSpan = document.createElement('span');
    stockValueSpan.className = 'stock-cell__value';
    stockValueSpan.textContent = numberFormatter.format(product.unitsInStock);
    stockCell.appendChild(stockValueSpan);

    if (product.needsReorder()) {
      const thresholdSpan = document.createElement('span');
      thresholdSpan.className = 'stock-cell__threshold';
      thresholdSpan.textContent = `Min ${numberFormatter.format(product.reorderLevel)}`;
      stockCell.appendChild(thresholdSpan);
    }

    const statusCell = document.createElement('td');
    statusCell.dataset.field = 'status';
    statusCell.dataset.label = 'Status';
    statusCell.appendChild(createStatusTag(product));

    row.append(nameCell, categoryCell, supplierCell, priceCell, stockCell, statusCell);
    fragment.appendChild(row);
  }

  elements.tbody.replaceChildren(fragment);
}

/**
 * Sync column header sort indicators and aria-sort attributes with state.sortBy.
 */
function syncSortIndicators() {
  for (const header of elements.sortHeaders) {
    const col = header.dataset.sortCol;
    const button = header.querySelector('.th-sort-btn');
    const indicator = header.querySelector('.th-sort-indicator');

    if (state.sortBy === `${col}-asc`) {
      header.setAttribute('aria-sort', 'ascending');
      if (button) button.dataset.active = 'true';
      if (indicator) indicator.textContent = '↑';
    } else if (state.sortBy === `${col}-desc`) {
      header.setAttribute('aria-sort', 'descending');
      if (button) button.dataset.active = 'true';
      if (indicator) indicator.textContent = '↓';
    } else {
      header.setAttribute('aria-sort', 'none');
      if (button) button.dataset.active = 'false';
      if (indicator) indicator.textContent = '↕';
    }
  }
}

/**
 * Recompute visible rows, update KPI summary, and switch empty/table panels.
 */
function render() {
  if (state.hasError || state.isLoading) {
    return;
  }

  const hasActiveFilters =
    state.searchQuery.trim() !== '' ||
    state.selectedCategory !== 'all' ||
    state.sortBy !== 'name-asc' ||
    state.reorderOnly;

  elements.clearFiltersBtn.hidden = !hasActiveFilters;
  elements.reorderFilterBtn.setAttribute('aria-pressed', String(state.reorderOnly));

  syncSortIndicators();
  syncStateToUrl();

  const visibleProducts = getVisibleProducts();
  updateSummary(visibleProducts);

  elements.stateError.hidden = true;
  elements.stateLoading.hidden = true;

  if (visibleProducts.length === 0) {
    elements.tableContainer.hidden = true;
    elements.stateEmpty.hidden = false;
  } else {
    renderTableRows(visibleProducts);
    elements.stateEmpty.hidden = true;
    elements.tableContainer.hidden = false;
  }
}

function setLoadingState(isLoading) {
  state.isLoading = isLoading;
  elements.refreshBtn.disabled = isLoading;

  if (isLoading) {
    state.hasError = false;
    setControlsDisabled(true);
    elements.syncDot.dataset.state = 'loading';
    elements.syncStatus.textContent = 'Loading…';
    elements.stateLoading.hidden = false;
    elements.stateError.hidden = true;
    elements.stateEmpty.hidden = true;
    elements.tableContainer.hidden = true;
  } else {
    elements.stateLoading.hidden = true;
    setControlsDisabled(state.hasError);
  }
}

function showErrorState(message) {
  state.hasError = true;
  setControlsDisabled(true);
  elements.syncDot.dataset.state = 'error';
  elements.syncStatus.textContent = 'Connection error';
  elements.errorMessage.textContent = message;
  elements.stateError.hidden = false;
  elements.stateLoading.hidden = true;
  elements.stateEmpty.hidden = true;
  elements.tableContainer.hidden = true;

  elements.kpiTotalCount.textContent = '—';
  elements.kpiReorderCount.textContent = '—';
  elements.kpiStockValue.textContent = '—';
  elements.kpiTotalMeta.textContent = 'Data unavailable';
  elements.barOk.style.width = '0%';
  elements.barReorder.style.width = '0%';
  elements.barDiscontinued.style.width = '0%';
  elements.legendOk.textContent = 'In stock: —';
  elements.legendReorder.textContent = 'Needs reorder: —';
  elements.legendDiscontinued.textContent = 'Discontinued: —';
}

function canUpdateView() {
  return !state.isLoading && !state.hasError && state.products.length > 0;
}

function resetFilters() {
  state.searchQuery = '';
  state.selectedCategory = 'all';
  state.sortBy = 'name-asc';
  state.reorderOnly = false;

  elements.searchInput.value = '';
  elements.categorySelect.value = 'all';
  elements.sortSelect.value = 'name-asc';
  elements.reorderFilterBtn.setAttribute('aria-pressed', 'false');

  if (canUpdateView()) {
    render();
  }
}

function handleColumnSort(targetColumn) {
  const ascKey = `${targetColumn}-asc`;
  const descKey = `${targetColumn}-desc`;
  state.sortBy = state.sortBy === ascKey ? descKey : ascKey;
  elements.sortSelect.value = state.sortBy;
  render();
}

function bindEvents() {
  elements.searchInput.addEventListener('input', (event) => {
    state.searchQuery = event.target.value;
    if (canUpdateView()) {
      render();
    }
  });

  elements.categorySelect.addEventListener('change', (event) => {
    state.selectedCategory = event.target.value;
    if (canUpdateView()) {
      render();
    }
  });

  elements.sortSelect.addEventListener('change', (event) => {
    state.sortBy = event.target.value;
    if (canUpdateView()) {
      render();
    }
  });

  elements.reorderFilterBtn.addEventListener('click', () => {
    if (!canUpdateView()) {
      return;
    }
    state.reorderOnly = !state.reorderOnly;
    render();
  });

  for (const button of elements.sortButtons) {
    button.addEventListener('click', () => {
      if (canUpdateView()) {
        handleColumnSort(button.dataset.sortTarget);
      }
    });
  }

  elements.clearFiltersBtn.addEventListener('click', resetFilters);
  elements.emptyResetBtn.addEventListener('click', resetFilters);
  elements.refreshBtn.addEventListener('click', loadInventory);
  elements.retryBtn.addEventListener('click', loadInventory);
}

readStateFromUrl();
bindEvents();
loadInventory();
