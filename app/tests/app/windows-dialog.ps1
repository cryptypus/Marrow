# Operate only on common file dialogs belonging to the test process.
param([int]$TestPid, [string]$FileName)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TestDialog {
    delegate bool Callback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Callback callback, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr window, uint msg, IntPtr param, IntPtr value);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr window, uint msg, IntPtr param, IntPtr value);
    public static string Seen = "";
    public static bool Choose(int pid, string path) {
        bool done = false;
        var name = new StringBuilder(256);
        Seen = "";
        EnumWindows((win, unused) => {
            int owner;
            GetWindowThreadProcessId(win, out owner);
            if (owner != pid || !IsWindowVisible(win)) return true;
            GetClassName(win, name, 256);
            Seen += name.ToString() + " ";
            if (name.ToString() != "#32770") return true;
            IntPtr edit = IntPtr.Zero, button = IntPtr.Zero;
            EnumChildWindows(win, (child, data) => {
                GetClassName(child, name, 256);
                int id = GetDlgCtrlID(child);
                if(name.ToString()=="Edit" || name.ToString()=="Button") Seen += name.ToString()+id+" ";
                if (name.ToString()=="Edit" && (id==1148 || id==1001)) edit = child;
                if (name.ToString()=="Button" && id==1) button = child;
                return true;
            }, IntPtr.Zero);
            if (edit == IntPtr.Zero || button == IntPtr.Zero) return true;
            System.Threading.Thread.Sleep(400);
            // EM_SETSEL followed by WM_CHAR makes the shell update its filename model.
            SendMessage(edit, 177, IntPtr.Zero, new IntPtr(-1));
            foreach (char c in path) SendMessage(edit, 258, new IntPtr(c), new IntPtr(1));
            System.Threading.Thread.Sleep(250);
            done = PostMessage(button,245,IntPtr.Zero,IntPtr.Zero);
            return !done;
        }, IntPtr.Zero);
        return done;
    }
}
"@
$end = [DateTime]::UtcNow.AddSeconds(10)
while ([DateTime]::UtcNow -lt $end) {
    Start-Sleep -Milliseconds 200
    if ([TestDialog]::Choose($TestPid, $FileName)) { exit 0 }
}
throw "No file dialog for PID $TestPid. Found $([TestDialog]::Seen)"
