# realdata: real Indian market universe for the demo dataset

Replaces the fictional market layer of `backend/data` (fake banks, ISINs, random-walk prices, synthetic indices) with real data and re-bases the fictional investor/platform layer onto it.

Pipeline: `python -I backend/tools/datagen/run_all.py` runs `build.py` first, then the enrichment generators; `python -I backend/tools/datagen/verify.py` checks integrity; `python -I backend/tools/realdata/report.py` prints returns vs benchmark and mandate breaches.

| File | Role |
|---|---|
| `fetch.py` | Downloads and caches raw data in `cache/` (committed, so builds are offline and reproducible). `--refresh` re-downloads. Needs `yfinance` only for fundamentals. |
| `mapping.py` | Fictional symbol to real instrument (40 equities, 8 funds, 4 ETFs, indices). |
| `build.py` | Stdlib-only builder: calendar, instruments, issuers, prices, benchmarks, corporate actions, ledger, holdings, custodian file, cash; writes `base/`. |
| `overlay.py` | Hand-tuned multipliers on template BUY notionals (concentration for genuine mandate breaches). |
| `fundamentals.py` | Real Yahoo statements to `issuer_financials` rows. |
| `template/txn_template.csv` | Trading pattern (accounts, dates, notionals, sell fractions) of the original fictional ledger, re-priced at real closes. Produced once by `make_template.py` from the pristine data. |
| `base/` | Inputs for datagen: real fundamentals, USDINR / VIX, answer key EX001-EX021, manifest and dictionary. |
| `report.py` | Sanity report. |

## Sources
- Equities, ETFs, indices, USDINR, India VIX: Yahoo Finance chart API (daily closes, dividend and split events).
- ISIN, legal name, listing date, face value: NSE archives (`EQUITY_L.csv`); bonds and G-secs: NSE `DEBT.csv` (ISIN, coupon, maturity). Every ISIN passes the ISO-6166 check digit.
- Mutual funds and ETF ISINs, NAVs: api.mfapi.in (AMFI data).
- Fundamentals: yfinance statements. Missing items stay blank (no NIM/GNPA, no reported dates; quarters partial).

## What is real, what is modelled
- Real: equity and ETF closes, fund NAVs, index levels, dividends, USDINR, VIX, ISINs, issuer names, fundamentals.
- Prices are Yahoo split/bonus-ADJUSTED closes (restated to today's share basis); quantities in the ledger are on the same basis, so no CA quantity rows are generated. Splits/bonuses (HDFC Bank 1:1, Bajaj Finance split + 4:1 bonus) are listed in `corporate_actions` for information. Dividend payment date is modelled as ex-date + 21 days.
- MODEL (`source_id=SRC_MODEL`): clean prices of the 4 G-secs and 4 AAA bonds, the bond benchmark, G-sec yields, T-bill. The 10Y yield path is inferred day by day from the NAV of a real 10-year constant-maturity gilt fund (modified duration 7, anchored at 6.75% on 2024-11-29; range 6.2-7.3%), curve shape and credit spreads are assumptions. Corporate bond coupon frequency is assumed annual, ratings (AAA) are as publicly known and not re-verified.
- Benchmarks are PRICE return indices (not TRI). The Nifty Midsmallcap 400 is not on Yahoo: proxy = 65% Midcap 150 + 35% Smallcap 250. Constituent weights are approximate (current share count x price) for the members present in the master.
- `fund_constituents` is ILLUSTRATIVE (source `SRC_ILLUSTRATIVE`), not real fund disclosures.
- RBI repo schedule is real to 2025-12-05 (carried forward after); CPI is blank (no verified source).

## Mapping (fictional to real)
Banks/financials: ARUNBANK HDFC Bank, SAHYBANK ICICI Bank, NARMBANK SBI, KAVFIN Bajaj Finance, SURAKLIFE HDFC Life (subsidiary of HDFC Bank, kept as the group-exposure pair), GODSFB AU SFB, SINDHUMF CreditAccess Grameen. IT: VISTINFO Infosys, MEGHTECH TCS, PRAGSOFT Tech Mahindra, ANANTDIG Mphasis. Others: BVENERGY Reliance, UJJPOWER NTPC, ANUPCONS HUL, PRABFOOD Nestle India, HIMLEAF ITC, DHANPHARM Sun Pharma, RATHMOT M&M, CHAKAUTO Bajaj Auto, LOHITSTL Tata Steel, SETUTEL Bharti Airtel, VKENGG L&T, SHILACEM UltraTech, NILHOSP Fortis, KSHCHEM Linde India, PRITHREAL Godrej Properties, TARANGEL Dixon, VAYULOG GMR Airports, SANJLABS Alkem, AGNIRENEW NHPC, TANTUCAB KEI, MADHUBREW Radico Khaitan, SARAUTOC Bharat Forge, PUSHPAKAV Great Eastern Shipping, GANGTEX Vardhman Textiles, KESARAGRO Chambal Fertilisers, MAYURPNT Kajaria, NEELPIPE Kirloskar Brothers, RATNJWL Thangamayil, CHHAYAMED Sun TV (sector/cap blank on purpose). Peers within a sector were chosen so the equal-weight basket tracks its index plausibly.
Funds: HDFC Liquid / Short Term / Large Cap / Mid Cap, ICICI Pru Corporate Bond / Gilt / Flexi Cap / Balanced Advantage (direct growth); ETFs NIFTYBEES, BANKBEES, GOLDBEES, LIQUIDBEES. Bonds: GS 7.06% 2028, 6.10% 2031, 7.10% 2034, 7.18% 2037; HDFC Bank 7.71% 2033, NTPC 8.48% 2028, PFC 8.30% 2027, NABARD 7.70% 2027.

## Dropped or changed exceptions
- EX043 (raw prices not split-adjusted) and EX045 (matured bond still ACTIVE) cannot survive (adjusted prices; no listed bond matures in the window). Their ids now hold "prices are restated" and "bond prices are model-derived".
- Planted and kept: EX005, EX008 (KEI quotes removed), EX009-EX012, EX014-EX021 (recomputed), EX022-EX028 (re-targeted), EX029 onwards.

## Re-running
`python backend/tools/realdata/fetch.py --refresh` then `run_all.py`. Results will differ if Yahoo history changes. `make_template.py` is provenance only.
