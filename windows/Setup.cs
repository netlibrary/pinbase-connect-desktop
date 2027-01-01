using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

#if !TESTS
[assembly: AssemblyTitle("Pinbase Desktop Setup")]
#endif

namespace Pinbase {
    static class Setup {
        const string Product = "Pinbase Desktop";
        static string T(string de, string en) {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName=="de" ? de : en;
        }
        static readonly string App = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                                "Pinbase Agent Connector","Pinbase Agent Connector.exe");
        // What the app cannot do without
        static readonly string[] Needed = {
#if NODE
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Pinbase","Node","node.exe"),
#endif
#if WEBVIEW
            Beside("Microsoft.Web.WebView2.Core.dll"),Beside("Microsoft.Web.WebView2.WinForms.dll"),Beside("WebView2Loader.dll"),
#endif
        };
        static string Beside(string name) { return Path.Combine(Path.GetDirectoryName(App),name); }
        static bool Complete() { return Array.TrueForAll(Needed,File.Exists); }
        [DllImport("msi.dll",CharSet=CharSet.Unicode)]
        static extern int MsiOpenPackageEx(string path,int options,out int product);
        [DllImport("msi.dll",CharSet=CharSet.Unicode)]
        static extern int MsiGetProductProperty(int product,string name,StringBuilder value,ref int length);
        [DllImport("msi.dll")]
        static extern int MsiCloseHandle(int handle);
        [DllImport("msi.dll",CharSet=CharSet.Unicode)]
        static extern int MsiQueryProductState(string code);
        // 5: exactly this installer is already in place for this user. Windows then brings back missing files only on request.
        static bool Installed(string msi) {
            int product;
            if(MsiOpenPackageEx(msi,1,out product)!=0) throw new InvalidOperationException();
            try {
                var code=new StringBuilder(64);
                int length=code.Capacity;
                if(MsiGetProductProperty(product,"ProductCode",code,ref length)!=0) throw new InvalidOperationException();
                return MsiQueryProductState(code.ToString())==5;
            } finally { MsiCloseHandle(product); }
        }
        static bool Running() {
            Mutex existing;
            if(!Mutex.TryOpenExisting(@"Local\Pinbase.ConnectDesktop",out existing)) return false;
            existing.Dispose();
            return true;
        }

        static T WithMsi<T>(Func<string,string,T> use) {
            string folder=Path.Combine(Path.GetTempPath(),"Pinbase-"+Guid.NewGuid().ToString("N"));
            string msi=Path.Combine(folder,"Connector.msi");
            Directory.CreateDirectory(folder);
            try {
                using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream("Connector.msi"))
                using(var output=new FileStream(msi,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                    input.CopyTo(output);
                return use(msi,folder);
            } finally {
                try { File.Delete(msi); Directory.Delete(folder); } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
        }

        static int Install() {
            return WithMsi((msi,folder)=>{
                string repair=Installed(msi)?" REINSTALL=ALL REINSTALLMODE=omus":"";
                var command=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"msiexec.exe"),
                    "/i \""+msi+"\" /qn /norestart"+repair) {UseShellExecute=false,WorkingDirectory=folder};
                using(var process=Process.Start(command)) {
                    process.WaitForExit();
                    return process.ExitCode;
                }
            });
        }

        [STAThread]
        static int Main(string[] args) {
            if(args.Length==1 && args[0]=="--check") {
                using(var data=Assembly.GetExecutingAssembly().GetManifestResourceStream("Connector.msi"))
                    if(data==null || data.Length==0 || data.ReadByte()!=0xd0 || data.ReadByte()!=0xcf) return 1;
                // A product code of its own for every build: this one cannot be installed yet.
                try { return WithMsi((msi,folder)=>Installed(msi)) ? 4 : 0; } catch { return 5; }
            }
            int parent=0;
            bool update=args.Length==2 && args[0]=="--update" && int.TryParse(args[1],out parent) && parent>0;
            if(args.Length!=0 && !update) return 2;
            Application.EnableVisualStyles();
            bool first;
            using(var mutex=new Mutex(true,@"Local\Pinbase.AgentConnector.Setup",out first)) {
                if(!first) return 3;
                try {
                    if(update) {
                        try {
                            using(var prior=Process.GetProcessById(parent)) {
                                if(!prior.WaitForExit(30000)) throw new TimeoutException();
                            }
                        } catch(ArgumentException) { /* The previous process already exited. */ }
                    } else {
                        if(MessageBox.Show(T("Pinbase Desktop für dein Windows-Konto installieren und starten?\n\nDu findest die App danach im Startmenü. Bestehende Verbindungen und Freigaben bleiben erhalten.",
                            "Install and start Pinbase Desktop for your Windows account?\n\nYou can open the app from the Start menu. Existing connections and approvals are kept."),
                            Product,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return 0;
                    }
                    while(Running()) {
                        if(MessageBox.Show(T("Beende Pinbase Desktop über das Symbol im Infobereich. Warte, bis laufende Aufträge fertig sind. Klicke dann auf „Wiederholen“.",
                            "Quit Pinbase Desktop from the system tray. Wait for active tasks to finish, then choose Retry."),
                            Product,MessageBoxButtons.RetryCancel,MessageBoxIcon.Information)!=DialogResult.Retry) return 0;
                    }
                    var expected=Assembly.GetExecutingAssembly().GetName().Version;
                    if(File.Exists(App) && AssemblyName.GetAssemblyName(App).Version>expected) {
                        MessageBox.Show(T("Eine neuere Version ist bereits installiert.","A newer version is already installed."),Product);
                    } else {
                        int code=Install();
                        // 3010 with the new version in place: a chat still runs the former node.exe. Windows deletes it later.
                        bool placed=File.Exists(App) && AssemblyName.GetAssemblyName(App).Version==expected && Complete();
                        if(code==3010 && !placed) {
                            MessageBox.Show(T("Starte Windows neu, um das Update abzuschließen.","Restart Windows to complete the update."),Product);
                            return 0;
                        }
                        if((code!=0 && code!=3010) || !placed)
                            throw new InvalidOperationException();
                    }
                    Launch(update);
                    return 0;
                } catch {
                    MessageBox.Show(T("Installation fehlgeschlagen. Prüfe, ob die App beendet ist, und versuche es erneut. Kopplung und Freigaben bleiben erhalten.",
                        "Installation failed. Make sure the app has closed and try again. Your pairing and approvals are kept."),Product,MessageBoxButtons.OK,MessageBoxIcon.Warning);
                    if(update && File.Exists(App) && !Running()) try { Launch(true); } catch {}
                    return 1;
                }
            }
        }
        static void Launch(bool update) { Process.Start(Command(update)).Dispose(); }
        // After an update the app starts as quietly as with Windows, see Autostart.Argument. Only a start by hand opens the chats.
        internal static ProcessStartInfo Command(bool update) {
            return new ProcessStartInfo(App,update?"--autostart":"") {UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(App)};
        }
    }
}
