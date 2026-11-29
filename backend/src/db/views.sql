-- Resolved views over the raw source tables. Source priority: custodian wins for settled
-- positions and cash, PMS for trades and trade-date views, CRM for investor profile.

CREATE VIEW v_holdings AS
SELECT h.as_of_date, h.account_id, h.portfolio_id, h.investor_id, h.isin, h.symbol, h.quantity,
       h.avg_cost, h.cost_value, h.price, h.price_date, h.market_value, h.accrued_interest,
       h.total_value, h.weight_pct,
       i.instrument_name, i.instrument_type, i.asset_class, i.sub_asset_class, i.sector, i.industry,
       i.market_cap_category, i.issuer_id, i.credit_rating, i.amc_name, i.maturity_date
FROM holdings_pms h LEFT JOIN instrument_master i ON i.isin = h.isin;

CREATE VIEW v_custodian_holdings AS
SELECT to_date(c.valuation_date, 'DD-MM-YYYY') AS as_of_date,
       a.account_id, a.portfolio_id, a.investor_id, c.isin_code AS isin,
       c.security_name, c.holding_qty AS quantity, c.free_qty, c.pledged_qty,
       c.closing_price AS price, c.valuation_amount_inr AS value
FROM custodian_holdings_raw c
JOIN account_master a ON a.custodian_client_code = c.client_code;

CREATE VIEW v_nav AS
WITH hv AS (
  SELECT as_of_date, account_id, SUM(total_value) AS holdings_value FROM holdings_pms GROUP BY 1, 2
), cash AS (
  SELECT as_of_date, account_id, balance_inr AS cash FROM cash_balances WHERE source_id = 'SRC_PMS'
)
SELECT hv.as_of_date, hv.account_id, a.portfolio_id, a.investor_id,
       hv.holdings_value, COALESCE(cash.cash, 0) AS cash,
       hv.holdings_value + COALESCE(cash.cash, 0) AS nav
FROM hv JOIN account_master a ON a.account_id = hv.account_id
LEFT JOIN cash ON cash.as_of_date = hv.as_of_date AND cash.account_id = hv.account_id;

CREATE VIEW v_current_risk AS
SELECT * FROM investor_risk_profile WHERE is_current = 'Y';
