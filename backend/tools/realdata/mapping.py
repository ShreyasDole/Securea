"""Fictional symbol -> real instrument mapping for the SECUREA demo dataset.

Only market-universe identities are mapped here. The investor / platform layer (people, roles,
accounts, mandates, approvals) stays fictional.

Equity row:  old_symbol -> dict(yahoo, sector, industry, cap)
  yahoo    Yahoo Finance ticker (NSE, ".NS")
  sector   NSE-style sector label (taxonomy already used by the dataset)
  industry NSE-style industry label
  cap      LARGE / MID / SMALL (AMFI-style bucket; kept equal to the fictional instrument's bucket)
ISIN, legal name and NSE symbol are NOT written here: fetch.py resolves them from Yahoo / yfinance
and build.py refuses to continue if an ISIN fails the ISO-6166 check digit.
"""

EQUITIES = {
    # ---- LARGE (20)
    "ARUNBANK":  dict(yahoo="HDFCBANK.NS",   sector="Financial Services", industry="Private Sector Bank", cap="LARGE"),
    "SAHYBANK":  dict(yahoo="ICICIBANK.NS",  sector="Financial Services", industry="Private Sector Bank", cap="LARGE"),
    "NARMBANK":  dict(yahoo="SBIN.NS",       sector="Financial Services", industry="Public Sector Bank", cap="LARGE"),
    "KAVFIN":    dict(yahoo="BAJFINANCE.NS", sector="Financial Services", industry="Non Banking Financial Company", cap="LARGE"),
    "VISTINFO":  dict(yahoo="INFY.NS",       sector="Information Technology", industry="IT Services", cap="LARGE"),
    "MEGHTECH":  dict(yahoo="TCS.NS",        sector="Information Technology", industry="IT Services", cap="LARGE"),
    "PRAGSOFT":  dict(yahoo="TECHM.NS",      sector="Information Technology", industry="IT Services", cap="LARGE"),
    "BVENERGY":  dict(yahoo="RELIANCE.NS",   sector="Oil Gas & Consumable Fuels", industry="Refineries & Marketing", cap="LARGE"),
    "UJJPOWER":  dict(yahoo="NTPC.NS",       sector="Power", industry="Power Generation", cap="LARGE"),
    "ANUPCONS":  dict(yahoo="HINDUNILVR.NS", sector="Fast Moving Consumer Goods", industry="Personal Products", cap="LARGE"),
    "PRABFOOD":  dict(yahoo="NESTLEIND.NS",  sector="Fast Moving Consumer Goods", industry="Packaged Foods", cap="LARGE"),
    "HIMLEAF":   dict(yahoo="ITC.NS",        sector="Fast Moving Consumer Goods", industry="Cigarettes & Tobacco Products", cap="LARGE"),
    "DHANPHARM": dict(yahoo="SUNPHARMA.NS",  sector="Healthcare", industry="Pharmaceuticals", cap="LARGE"),
    "RATHMOT":   dict(yahoo="M&M.NS",        sector="Automobile and Auto Components", industry="Passenger Cars & Utility Vehicles", cap="LARGE"),
    "CHAKAUTO":  dict(yahoo="BAJAJ-AUTO.NS", sector="Automobile and Auto Components", industry="2/3 Wheelers", cap="LARGE"),
    "LOHITSTL":  dict(yahoo="TATASTEEL.NS",  sector="Metals & Mining", industry="Iron & Steel", cap="LARGE"),
    "SETUTEL":   dict(yahoo="BHARTIARTL.NS", sector="Telecommunication", industry="Telecom Services", cap="LARGE"),
    "VKENGG":    dict(yahoo="LT.NS",         sector="Capital Goods", industry="Construction & Engineering", cap="LARGE"),
    "SHILACEM":  dict(yahoo="ULTRACEMCO.NS", sector="Construction Materials", industry="Cement & Cement Products", cap="LARGE"),
    "SURAKLIFE": dict(yahoo="HDFCLIFE.NS",   sector="Financial Services", industry="Life Insurance", cap="LARGE"),
    # ---- MID (12)
    "GODSFB":    dict(yahoo="AUBANK.NS",     sector="Financial Services", industry="Small Finance Bank", cap="MID"),
    "NILHOSP":   dict(yahoo="FORTIS.NS",     sector="Healthcare", industry="Hospital", cap="MID"),
    "KSHCHEM":   dict(yahoo="LINDEINDIA.NS", sector="Chemicals", industry="Industrial Gases", cap="MID"),
    "PRITHREAL": dict(yahoo="GODREJPROP.NS", sector="Realty", industry="Residential Commercial Projects", cap="MID"),
    "TARANGEL":  dict(yahoo="DIXON.NS",      sector="Consumer Durables", industry="Consumer Electronics", cap="MID"),
    "VAYULOG":   dict(yahoo="GMRAIRPORT.NS", sector="Services", industry="Airport & Airport Services", cap="MID"),
    "SANJLABS":  dict(yahoo="ALKEM.NS",      sector="Healthcare", industry="Pharmaceuticals", cap="MID"),
    "AGNIRENEW": dict(yahoo="NHPC.NS",       sector="Power", industry="Power Generation", cap="MID"),
    "TANTUCAB":  dict(yahoo="KEI.NS",        sector="Capital Goods", industry="Cables - Electricals", cap="MID"),
    "MADHUBREW": dict(yahoo="RADICO.NS",     sector="Fast Moving Consumer Goods", industry="Breweries & Distilleries", cap="MID"),
    "ANANTDIG":  dict(yahoo="MPHASIS.NS",    sector="Information Technology", industry="IT Services", cap="MID"),
    "SARAUTOC":  dict(yahoo="BHARATFORG.NS", sector="Automobile and Auto Components", industry="Auto Components & Equipments", cap="MID"),
    # ---- SMALL (8)
    "PUSHPAKAV": dict(yahoo="GESHIP.NS",     sector="Services", industry="Shipping", cap="SMALL"),
    "GANGTEX":   dict(yahoo="VTL.NS",        sector="Textiles", industry="Other Textile Products", cap="SMALL"),
    "KESARAGRO": dict(yahoo="CHAMBLFERT.NS", sector="Chemicals", industry="Fertilizers", cap="SMALL"),
    "MAYURPNT":  dict(yahoo="KAJARIACER.NS", sector="Consumer Durables", industry="Ceramics & Tiles", cap="SMALL"),
    "NEELPIPE":  dict(yahoo="KIRLOSBROS.NS", sector="Capital Goods", industry="Industrial Products - Pumps", cap="SMALL"),
    "SINDHUMF":  dict(yahoo="CREDITACC.NS",  sector="Financial Services", industry="Microfinance Institutions", cap="SMALL"),
    "RATNJWL":   dict(yahoo="THANGAMAYL.NS", sector="Consumer Durables", industry="Gems Jewellery And Watches", cap="SMALL"),
    "CHHAYAMED": dict(yahoo="SUNTV.NS",      sector="", industry="Media & Entertainment", cap=""),   # EX005: sector / cap deliberately blank
}

# Parent / subsidiary pair kept for the group-exposure story: HDFC Life (SURAKLIFE) is a subsidiary of HDFC Bank (ARUNBANK).
PARENT_PAIR = ("SURAKLIFE", "ARUNBANK")
GROUP_NAME = "HDFC Group"

# Mutual funds: old symbol -> mfapi scheme code (direct plan, growth option; api.mfapi.in/mf/<code>).
FUNDS = {
    "TRLIQ": 119091,   # HDFC Liquid Fund - Direct Plan - Growth Option
    "TRSHD": 119016,   # HDFC Short Term Fund (Short Term Debt) - Direct Plan - Growth Option
    "SPCBF": 120692,   # ICICI Prudential Corporate Bond Fund - Direct Plan - Growth
    "SPGLT": 120590,   # ICICI Prudential Gilt Fund - Direct Plan - Growth
    "TRLCF": 119018,   # HDFC Large Cap Fund - Direct Plan - Growth Option
    "SPFLX": 148990,   # ICICI Prudential Flexi Cap Fund - Direct Plan - Growth
    "TRMID": 118989,   # HDFC Mid Cap Fund - Direct Plan - Growth Option
    "SPBAF": 120377,   # ICICI Prudential Balanced Advantage Fund - Direct Plan - Growth
}
# Used only to infer a model 10Y G-sec yield path (see build.py): ICICI Prudential 10 year Constant Maturity Gilt Fund
GILT_PROXY_CODE = 131061
FUND_AMC = {"TRLIQ": "HDFC", "TRSHD": "HDFC", "TRLCF": "HDFC", "TRMID": "HDFC",
            "SPCBF": "ICICI", "SPGLT": "ICICI", "SPFLX": "ICICI", "SPBAF": "ICICI"}

# ETFs (Yahoo tickers). All four are Nippon India ETFs.
ETFS = {
    "TRLCETF":   dict(yahoo="NIFTYBEES.NS", mf=140084,  name="Nippon India ETF Nifty 50 BeES", sub="Equity ETF", ac="EQUITY"),
    "TRBNKETF":  dict(yahoo="BANKBEES.NS", mf=140087,   name="Nippon India ETF Nifty Bank BeES", sub="Equity ETF", ac="EQUITY"),
    "SPGOLDETF": dict(yahoo="GOLDBEES.NS", mf=140088,   name="Nippon India ETF Gold BeES", sub="Gold ETF", ac="COMMODITY"),
    "SPLIQETF":  dict(yahoo="LIQUIDBEES.NS", mf=140086, name="Nippon India ETF Nifty 1D Rate Liquid BeES", sub="Debt ETF", ac="FIXED_INCOME"),
}

INDICES = {  # benchmark id -> candidate Yahoo tickers (first that returns full history wins)
    "BM_LC":       ["^NSEI"],
    "BM_BROAD":    ["^CRSLDX"],
    "BM_MIDSMALL": ["NIFTYMIDCAP150.NS", "NIFTYSMLCAP250.NS"],   # proxy: 65% / 35% blend (Nifty Midsmallcap 400 is not on Yahoo)
}
MIDSMALL_WEIGHTS = (0.65, 0.35)

MACRO = ["INR=X", "^INDIAVIX"]   # USDINR and India VIX (Yahoo)
