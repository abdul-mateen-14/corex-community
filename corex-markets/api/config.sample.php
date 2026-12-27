<?php
/* Corex Markets config template — the installer writes the real config.php.
 * Copy to config.php and fill in your VistaPanel → MySQL Databases values,
 * or just run install/index.php instead (recommended). */
return array(
    "db_host"  => "localhost",
    "db_port"  => 3306,
    "db_name"  => "epiz_XXXXX_corex",
    "db_user"  => "epiz_XXXXX",
    "db_pass"  => "CHANGE-ME",
    "token"    => "CHANGE-ME-random-ingest-token",
    "cron_key" => "CHANGE-ME-random-cron-key",
);
