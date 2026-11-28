Option Explicit

Dim shell, fso, scriptDir, projectRoot, ps1, command

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projectRoot = fso.GetParentFolderName(scriptDir)
ps1 = fso.BuildPath(scriptDir, "start-local-server.ps1")

shell.CurrentDirectory = projectRoot
command = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File " & Chr(34) & ps1 & Chr(34)
shell.Run command, 0, True
