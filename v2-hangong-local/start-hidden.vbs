Option Explicit
Dim shell, files, nodePath, launcherPath, command, result
If WScript.Arguments.Count <> 2 Then WScript.Quit 2
nodePath = WScript.Arguments(0)
launcherPath = WScript.Arguments(1)
Set files = CreateObject("Scripting.FileSystemObject")
If Not files.FileExists(nodePath) Then WScript.Quit 3
If Not files.FileExists(launcherPath) Then WScript.Quit 4
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = files.GetParentFolderName(launcherPath)
command = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & launcherPath & Chr(34)
' Window style 0 hides the launcher as well as its console.
' Wait so Task Scheduler receives the launcher's actual exit status.
result = shell.Run(command, 0, True)
WScript.Quit result
