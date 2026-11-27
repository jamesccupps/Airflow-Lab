@echo off
rem Starts the local page server and opens Airflow Lab in the default browser.
start "Airflow Lab server" /min node "%~dp0serve.mjs" 5190
timeout /t 1 /nobreak >nul
start "" http://localhost:5190/
