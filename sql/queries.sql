-- ============================================================================
-- Northwind Stock Inventory Monitor — SQL Queries
-- Assumes tables: Products, Categories, Suppliers (Discontinued: 0 = active, 1 = discontinued)
-- ============================================================================

-- 1. Active products costing more than 20, sorted from highest price to lowest
SELECT
    p.ProductName,
    p.UnitPrice
FROM Products AS p
WHERE p.Discontinued = 0
  AND p.UnitPrice > 20
ORDER BY p.UnitPrice DESC, p.ProductName ASC;

-- 2. Product name and category name for all products in the Seafood category
SELECT
    p.ProductName,
    c.CategoryName
FROM Products AS p
INNER JOIN Categories AS c ON p.CategoryID = c.CategoryID
WHERE c.CategoryName = 'Seafood'
ORDER BY p.ProductName ASC;

-- 3. Product name, category name, supplier name, and country for products needing reorder
--    Rule: active (Discontinued = 0) and UnitsInStock <= ReorderLevel
SELECT
    p.ProductName,
    c.CategoryName,
    s.CompanyName,
    s.Country
FROM Products AS p
INNER JOIN Categories AS c ON p.CategoryID = c.CategoryID
INNER JOIN Suppliers AS s ON p.SupplierID = s.SupplierID
WHERE p.Discontinued = 0
  AND p.UnitsInStock <= p.ReorderLevel
ORDER BY p.ProductName ASC;
