@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python не найден в PATH. Нужен Python 3.8 или новее.
  pause
  exit /b 1
)

echo Сборка страниц...
python build.py
if errorlevel 1 (
  echo Сборка не удалась. Смотрите ошибку выше.
  pause
  exit /b 1
)

netstat -ano | findstr "LISTENING" | findstr ":8765 " >nul
if errorlevel 1 (
  start "Вики TALARIX MES - сервер, закрыть окно для остановки" cmd /k "python -m http.server 8765 --directory site"
  timeout /t 1 /nobreak >nul
) else (
  echo Сервер уже запущен на порту 8765, открываю браузер.
)

start "" "http://localhost:8765/"
echo Готово. Сервер работает в отдельном окне, закройте его для остановки.
exit /b 0
