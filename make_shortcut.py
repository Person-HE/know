# Create a proper Windows .lnk desktop shortcut that points DIRECTLY at the
# self-contained portable exe. No cmd.exe, no .cmd launcher, no console window.
import os
import pythoncom
from win32com.shell import shell, shellcon

desktop = shell.SHGetSpecialFolderPath(0, shellcon.CSIDL_DESKTOP)
lnk_path = os.path.join(desktop, "KB Tool.lnk")

# Fast-launch installed build (dir target): files live on disk, so the exe starts
# immediately with no 202 MB self-extraction. The backend is launched by the main
# process with windowsHide - no command line window, nothing to install.
# The portable single-file "KB Tool.exe" in dist-pack/ is kept only for sharing.
target = r"D:\projects\SystemSOP\Know\dist-pack\win-unpacked\KB Tool.exe"
arguments = ""
workdir = r"D:\projects\SystemSOP\Know\dist-pack\win-unpacked"
icon = r"D:\projects\SystemSOP\Know\build\icon.ico"

lnk = pythoncom.CoCreateInstance(
    shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
    shell.IID_IShellLink,
)
lnk.SetPath(target)
lnk.SetArguments(arguments)
lnk.SetWorkingDirectory(workdir)
lnk.SetIconLocation(icon, 0)
lnk.SetShowCmd(1)  # SW_SHOWNORMAL
lnk.SetDescription("KB Tool - 桌面端知识库 (独立 Windows 应用)")

persist = lnk.QueryInterface(pythoncom.IID_IPersistFile)
persist.Save(lnk_path, 0)
print("CREATED:", lnk_path, "->", target)
