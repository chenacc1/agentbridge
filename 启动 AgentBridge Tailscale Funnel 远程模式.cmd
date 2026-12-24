@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-agentbridge.ps1" -Funnel -OpenDashboard
if errorlevel 1 (
  echo.
  echo AgentBridge Tailscale Funnel startup failed. See the message above.
  pause
)
