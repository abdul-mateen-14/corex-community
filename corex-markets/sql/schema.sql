-- Corex Markets — MySQL schema (InfinityFree free plan: ~400MB per database, host total 5GB)
-- The design keeps everything well under 1% of the 5GB budget in normal markets:
--   liq_raw     : every ingested liquidation order, 14-day retention (cron prunes)   ~1-5 MB/day typical
--   liq_hourly  : per-symbol hourly rollup (long/short USD + count) — exact, no scan of raw   ~2 MB
--   liq_daily   : per-symbol daily rollup, kept 400 days                                     ~0.5 MB
--   api_cache   : 20s response cache shared by all visitors (pruned by cron)                 ~1 MB
--   settings    : schema bookkeeping

CREATE TABLE IF NOT EXISTS liq_raw (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sym VARCHAR(20) NOT NULL,
  side ENUM('SELL','BUY') NOT NULL DEFAULT 'SELL',
  px DECIMAL(30,10) NOT NULL DEFAULT 0,
  qty DECIMAL(38,10) NOT NULL DEFAULT 0,
  usd DECIMAL(30,2) NOT NULL DEFAULT 0,
  oid VARCHAR(64) NOT NULL DEFAULT '',
  ts BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_oid (sym, oid),
  KEY idx_ts (ts),
  KEY idx_sym_ts (sym, ts),
  KEY idx_usd (usd)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS liq_hourly (
  sym VARCHAR(20) NOT NULL,
  h BIGINT UNSIGNED NOT NULL,
  long_usd DECIMAL(30,2) NOT NULL DEFAULT 0,
  short_usd DECIMAL(30,2) NOT NULL DEFAULT 0,
  n INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (sym, h)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS liq_daily (
  sym VARCHAR(20) NOT NULL,
  d BIGINT UNSIGNED NOT NULL,
  long_usd DECIMAL(30,2) NOT NULL DEFAULT 0,
  short_usd DECIMAL(30,2) NOT NULL DEFAULT 0,
  n INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (sym, d)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS api_cache (
  k VARCHAR(64) NOT NULL,
  payload MEDIUMTEXT,
  expires INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (k),
  KEY idx_exp (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  k VARCHAR(32) NOT NULL,
  v VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO settings (k, v) VALUES ('schema_version', '1');
