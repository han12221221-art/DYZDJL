Option Explicit
Dim files, shell, root, node, launcher, result
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = files.GetParentFolderName(WScript.ScriptFullName)
node = files.BuildPath(root, "runtime\node.exe")
launcher = files.BuildPath(root, "ensure-server.cjs")
If Not files.FileExists(node) Or Not files.FileExists(launcher) Then
  MsgBox "程序文件不完整，请重新解压完整迁移包。", 16, "工程获客工作台"
  WScript.Quit 1
End If
shell.CurrentDirectory = root
result = shell.Run(Chr(34) & node & Chr(34) & " " & Chr(34) & launcher & Chr(34), 0, True)
If result <> 0 Then MsgBox "启动失败，请检查 4319 端口是否被占用。", 16, "工程获客工作台"
