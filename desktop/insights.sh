#!/bin/bash
set -euo pipefail
db="$HOME/Library/Application Support/local.ga.github-assistant/desktop.sqlite3"
if [[ ! -f "$db" ]]; then echo '桌面端暂无记录'; exit 0; fi
# Older installations may not have the detailed token table yet.
token_rows=""
if [[ $(sqlite3 -readonly "$db" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='token_daily'") == 1 ]]; then
  token_rows="UNION ALL SELECT day,'tokens',n,total FROM token_daily"
fi
sqlite3 -readonly -header -column "$db" <<SQL
SELECT CASE WHEN EXISTS(SELECT 1 FROM prefs WHERE k='metrics' AND v='0') THEN '已暂停' ELSE '已开启' END AS 本机统计;
SELECT event AS 指标,
 SUM(CASE WHEN day>=date('now','localtime','-6 days') THEN n END) AS 本周次数,
 SUM(CASE WHEN day<date('now','localtime','-6 days') THEN n END) AS 上期次数,
 CASE WHEN event IN ('semantic','keyword','search_all','search_gitee','search_more','verify_candidates','model','profile','preview_readme','preview_cached','translate','translate_first','research','research_grounded','research_incomplete','research_partial','research_insufficient','research_cancel','download','download_error','download_cancel','update_check','update_download','update_download_error','update_download_cancel','source_index_build','source_index_hit','source_index_fallback') THEN ROUND(SUM(CASE WHEN day>=date('now','localtime','-6 days') THEN total END)*1.0/SUM(CASE WHEN day>=date('now','localtime','-6 days') THEN n END)) END AS 近七天平均毫秒,
 CASE WHEN event='tokens' THEN SUM(CASE WHEN day>=date('now','localtime','-6 days') THEN total END) END AS 近七天用量
 FROM (SELECT day,event,n,total FROM stats WHERE event!='tokens' $token_rows) WHERE day>=date('now','localtime','-13 days') GROUP BY event ORDER BY event;
SQL
