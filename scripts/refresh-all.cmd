@echo off
cd /d "%~dp0.."
call npm.cmd run fetch:snapshots || exit /b %ERRORLEVEL%
call npm.cmd run refresh:prices || exit /b %ERRORLEVEL%
call npm.cmd run generate:search-prices || exit /b %ERRORLEVEL%
call npm.cmd run generate:variants || exit /b %ERRORLEVEL%
call npm.cmd run generate:wowhead-cache || exit /b %ERRORLEVEL%
set "UPLOAD_PREFIX=itemvar_"
set "UPLOAD_OVERWRITE=1"
call npm.cmd run upload:variants || exit /b %ERRORLEVEL%
set "UPLOAD_PREFIX=realmvar_"
call npm.cmd run upload:variants || exit /b %ERRORLEVEL%
set "UPLOAD_PREFIX="
set "UPLOAD_OVERWRITE="
call npm.cmd run generate:levels || exit /b %ERRORLEVEL%
call npm.cmd run generate:fallback-levels || exit /b %ERRORLEVEL%
call npm.cmd run generate:tooltip-assets || exit /b %ERRORLEVEL%
call npm.cmd run repair:icons || exit /b %ERRORLEVEL%
call npm.cmd run generate:localize || exit /b %ERRORLEVEL%
call npm.cmd run generate:name || exit /b %ERRORLEVEL%
call npm.cmd run generate:cat || exit /b %ERRORLEVEL%
call npx.cmd wrangler deploy || exit /b %ERRORLEVEL%
