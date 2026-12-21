using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Pinbase Connect Desktop")]
[assembly: AssemblyVersion("1.4.0.0")]

namespace Pinbase {
    sealed class ConnectDesktop : ApplicationContext {
        const string Product = "Pinbase Connect Desktop";
        static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pinbase", "Connect Desktop");
        static readonly string[] Modules = {"desktop.mjs", "pairing.mjs", "device.mjs", "connect.mjs", "codex-client.mjs", "admin.mjs"};
        static readonly bool German = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "de";
        static string T(string de, string en) { return German ? de : en; }
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly Control ui = new Control();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly ToolStripMenuItem status = new ToolStripMenuItem(Product);
        readonly ToolStripMenuItem grants = new ToolStripMenuItem(T("Lokale Freigaben", "Local approvals"));
        readonly ToolStripMenuItem connect = new ToolStripMenuItem(T("Connect öffnen","Open Connect"));
        readonly ToolStripMenuItem admin = new ToolStripMenuItem();
        readonly ToolStripMenuItem disconnectAdmin = new ToolStripMenuItem(T("Admin-Verbindung trennen","Disconnect Admin"));
        readonly ToolStripSeparator adminStart = new ToolStripSeparator();
        readonly ToolStripSeparator adminEnd = new ToolStripSeparator();
        readonly Dictionary<string, Form> prompts = new Dictionary<string, Form>();
        readonly Process worker = new Process();
        bool stopping;
        Label heading, explanation;
        Button action;
        Form pairing;
        static readonly Icon ProductIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        static readonly Color Blue = Color.FromArgb(43,98,230);

        [STAThread]
        static int Main(string[] args) {
            var exe = Assembly.GetExecutingAssembly();
            if (args.Length == 1 && args[0] == "--check") {
                foreach (string m in Modules) if (exe.GetManifestResourceInfo(m) == null) return 1;
                using(var test=new ConnectDesktop()) {
                    if(!test.ui.IsHandleCreated) return 2;
                    test.AddAdminMenu();
                    if(test.admin.Available || test.disconnectAdmin.Available) return 8;
                    test.OnMessage("{\"type\":\"admin\",\"state\":\"idle\"}");
                    if(!test.admin.Available || !test.admin.Enabled || test.disconnectAdmin.Available) return 9;
                    test.AdminState("checking");
                    if(test.admin.Enabled || !test.disconnectAdmin.Available) return 10;
                    test.AdminState("open");
                    if(!test.admin.Enabled || !test.disconnectAdmin.Available) return 11;
                    test.OnMessage("{\"type\":\"offline\"}");
                    if(test.admin.Available || test.adminStart.Available || test.adminEnd.Available) return 12;
                    test.OnMessage("{\"type\":\"grants\",\"items\":[{\"id\":\"a\",\"folder\":\"C:\\\\Test\"}]}");
                    if(test.grants.DropDownItems.Count!=1 || test.grants.DropDownItems[0].Text!=@"C:\Test") return 3;
                    using(var welcome=test.Welcome()) {
                        if(welcome.Visible || welcome.Controls.Count!=4 || test.action==null) return 6;
                        foreach(Control c in welcome.Controls) if(c is TextBox) return 7;
                    }
                    using(var dialog=Dialog("Test","Example","Folder","OK",f=>{})) {
                        if(dialog.Controls.Count!=5 || dialog.Visible) return 4;
                        if(ProductIcon==null || test.tray.Icon!=ProductIcon || dialog.Icon!=ProductIcon) return 5;
                    }
                }
                return 0;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool first;
            using (var mutex = new Mutex(true, @"Local\Pinbase.ConnectDesktop",out first)) {
                if (!first) { MessageBox.Show(T("Connect läuft bereits im Infobereich.","Connect is running in the system tray."), Product); return 0; }
                try {
                    do {
                        using (var app = new ConnectDesktop(true)) {
                            Application.Run(app);
                            if (!app.reload) break;
                        }
                    } while(true);
                    return 0;
                } catch {
                    MessageBox.Show(T("Pinbase Connect Desktop konnte nicht starten. Prüfe, ob Node.js ab Version 22 installiert ist.",
                                      "Pinbase Connect Desktop could not start. Check that Node.js 22 or later is installed."),Product);
                    return 1;
                }
            }
        }

        static string Node() {
            string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
            if (!File.Exists(path) || FileVersionInfo.GetVersionInfo(path).FileMajorPart<22) {
                if (MessageBox.Show(T("Installiere Node.js ab Version 22. Downloadseite öffnen?", "Install Node.js 22 or later. Open the download page?"),Product,MessageBoxButtons.YesNo)==DialogResult.Yes)
                    Process.Start("https://nodejs.org/");
                throw new InvalidOperationException();
            }
            return path;
        }

        ConnectDesktop() {ui.CreateControl(); tray.Icon=ProductIcon;}
        ConnectDesktop(bool start) : this() {
            string node=Node();
            string folder=Path.Combine(Root,"1.4.0");
            Directory.CreateDirectory(folder);
            foreach (string m in Modules) {
                using (var source=Assembly.GetExecutingAssembly().GetManifestResourceStream(m))
                using (var output=File.Create(Path.Combine(folder,m))) source.CopyTo(output);
            }
            menu.Items.Add(status);
            status.Enabled=false;
            menu.Items.Add(connect);
            connect.Click += (s,e)=> Process.Start("https://pinbase.app/app/connect");
            menu.Items.Add(grants);
            AddAdminMenu();
            menu.Items.Add(T("Beenden","Quit"),null,(s,e)=>Stop());
            tray.Text=Product;
            tray.ContextMenuStrip=menu;
            tray.DoubleClick+=(s,e)=> {if (pairing!=null) pairing.Activate(); else menu.Show(Cursor.Position);};
            tray.Visible=true;
            worker.StartInfo=new ProcessStartInfo(node,"desktop.mjs") {
                WorkingDirectory=folder,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,
                RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8
            };
            worker.OutputDataReceived+=(s,e)=> {
                if(e.Data!=null && e.Data.StartsWith("PBC ",StringComparison.Ordinal))
                    Post(()=>OnMessage(e.Data.Substring(4)));
            };
            worker.ErrorDataReceived+=(s,e)=>{};
            worker.EnableRaisingEvents=true;
            worker.Exited+=(s,e)=> Post(()=> {
                if(!stopping) {
                    var retry=MessageBox.Show(T("Die Verbindung wurde getrennt. Erneut verbinden?", "Disconnected. Connect again?"),Product,MessageBoxButtons.YesNo);
                    reload=retry==DialogResult.Yes;
                }
                ExitThread();
            });
            worker.Start();
            worker.BeginOutputReadLine();
            worker.BeginErrorReadLine();
        }

        void AddAdminMenu() {
            menu.Items.AddRange(new ToolStripItem[]{adminStart,admin,disconnectAdmin,adminEnd});
            admin.Click+=(s,e)=>Send(new {action="adminOpen"});
            disconnectAdmin.Click+=(s,e)=>Send(new {action="adminClose"});
            AdminState("hidden");
        }
        void AdminState(string state) {
            bool checking=state=="checking";
            adminStart.Visible=adminEnd.Visible=admin.Visible=checking || state=="idle" || state=="open";
            admin.Enabled=!checking;
            admin.Text=checking ? T("Admin-Verbindung wird geprüft …","Checking Admin connection…")
                                : T("Pinbase Admin öffnen","Open Pinbase Admin");
            disconnectAdmin.Visible=checking || state=="open";
        }
        void AdminEvent(string state,string reason) {
            AdminState(state);
            if(state=="checking") Info(admin.Text);
            if(state=="open") {
                try { Process.Start("http://127.0.0.1:5100/"); }
                catch {
                    Send(new {action="adminClose"});
                    MessageBox.Show(T("Der Browser konnte nicht geöffnet werden. Prüfe deinen Standardbrowser.",
                        "Could not open the browser. Check your default browser."), Product);
                }
            }
            if(reason==null) return;
            string message;
            switch(reason) {
                case "busy": message=T("Port 5100 ist belegt. Prüfe, welche Anwendung ihn nutzt, und versuche es erneut.",
                    "Port 5100 is busy. Check which application is using it and try again.");break;
                case "missing": message=T("Windows OpenSSH fehlt. Installiere den OpenSSH-Client und versuche es erneut.",
                    "Windows OpenSSH is missing. Install the OpenSSH client and try again.");break;
                case "unreachable": message=T("Das Admin-Dashboard antwortet nicht. Prüfe, ob der Admin-Dienst läuft.",
                    "The Admin dashboard is not responding. Check that the Admin service is running.");break;
                default: message=T("Keine SSH-Verbindung. Prüfe das Serverziel und die SSH-Anmeldung auf diesem Rechner.",
                    "SSH is disconnected. Check the server address and SSH sign-in on this computer.");break;
            }
            MessageBox.Show(message, "Pinbase Admin",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }

        bool reload;
        void Post(Action callback) {
            if(!ui.IsDisposed && ui.IsHandleCreated) ui.BeginInvoke(callback);
        }
        void Send(object message) {
            if(worker.HasExited) return;
            // Keep the entire wire message ASCII even on Windows consoles with a legacy code page.
            string data=json.Serialize(message);
            var line=new StringBuilder();
            foreach(char c in data) if(c>127) line.Append("\\u"+((int)c).ToString("x4")); else line.Append(c);
            try { worker.StandardInput.WriteLine(line);worker.StandardInput.Flush(); } catch(IOException) {}
        }
        void Stop() {
            if(stopping) return;
            stopping=true;
            AdminState("hidden");
            status.Text=T("Warte auf laufende Aufträge …","Finishing active tasks…");
            Send(new {action="stop"});
        }
        protected override void ExitThreadCore() {
            tray.Visible=false;
            foreach(Form f in new List<Form>(prompts.Values)) f.Dispose();
            if(pairing!=null) pairing.Dispose();
            tray.Dispose(); menu.Dispose(); worker.Dispose(); ui.Dispose();
            base.ExitThreadCore();
        }
        void Info(string text) { tray.ShowBalloonTip(7000,Product,text,ToolTipIcon.Info); }
        void OnMessage(string line) {
            if(stopping) return;
            var m=json.Deserialize<Dictionary<string,object>>(line);
            switch((string)m["type"]) {
                case "welcome": case "retry": case "expired": ShowWelcome((string)m["type"]);break;
                case "browser":
                    string link=(string)m["url"];
                    if(!link.StartsWith("https://pinbase.app/app/connect#desktop/",StringComparison.Ordinal)) break;
                    ShowWelcome("waiting");
                    try {Process.Start(link);} catch {ShowWelcome("retry");}
                    break;
                case "online":
                    if(status.Text!="Online") Info(T("Rechner verbunden. Freigaben verwaltest du hier im Infobereich.",
                                                      "Computer connected. Manage folder approvals here in the system tray."));
                    status.Text="Online";
                    if(pairing!=null) pairing.Close();
                    break;
                case "offline": status.Text="Offline";AdminState("hidden");break;
                case "admin":
                    AdminEvent((string)m["state"],m.ContainsKey("reason") ? (string)m["reason"] : null);
                    break;
                case "ask": Ask(m);break;
                case "cancel":
                    Form f;
                    if(prompts.TryGetValue((string)m["request"],out f)) { f.Tag=true;f.Close(); }
                    break;
                case "grants":
                    grants.DropDownItems.Clear();
                    foreach(Dictionary<string,object> entry in (System.Collections.IEnumerable)m["items"]) {
                        string id=(string)entry["id"], folder=(string)entry["folder"];
                        grants.DropDownItems.Add(folder.Replace("&","&&"),null,(s,e)=> {
                            if(MessageBox.Show(T("Freigabe für neue Aufträge widerrufen?","Revoke approval for new tasks?")+"\n\n"+folder,
                               Product,MessageBoxButtons.YesNo, MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)
                                Send(new {action="revoke",id=id});
                        });
                    }
                    if(grants.DropDownItems.Count==0) grants.DropDownItems.Add(T("Keine Freigaben","No approvals")).Enabled=false;
                    break;
                case "folderError": Info(T("Der gewählte Ordner stimmt nicht überein. Fordere die Freigabe erneut an.",
                    "Folder mismatch. Request approval again."));break;
                case "saveError": Info(T("Änderung nicht gespeichert. Prüfe die lokalen Rechte.",
                    "Change not saved. Check local permissions."));break;
            }
        }

        static Form Dialog(string title,string details,string value,string positive,Action<Form> act) {
            var f=new Form {Text=Product,Icon=ProductIcon,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,
                MaximizeBox=false,MinimizeBox=false,ClientSize=new Size(504,300),BackColor=Color.White,
                Font=new Font("Segoe UI",10),AutoScaleMode=AutoScaleMode.Dpi,AutoScaleDimensions=new SizeF(96,96)};
            f.Controls.Add(new Label {Left=24,Top=22,Width=456,Height=54,Text=title,UseMnemonic=false,
                AutoEllipsis=true,Font=new Font("Segoe UI",13,FontStyle.Bold),ForeColor=Color.FromArgb(12,30,66)});
            f.Controls.Add(new Label {Left=24,Top=82,Width=456,Height=72,Text=details,UseMnemonic=false});
            f.Controls.Add(new TextBox {Left=24,Top=158,Width=456,Height=55,ReadOnly=true,Multiline=true,
                ScrollBars=value.Length>62?ScrollBars.Vertical:ScrollBars.None,
                Text=value,BackColor=Color.FromArgb(244,247,254),BorderStyle=BorderStyle.FixedSingle});
            var cancel=new Button {Left=151,Top=241,Width=143,Height=37,Text=T("Schließen","Close"),FlatStyle=FlatStyle.Flat};
            var ok=new Button {Left=306,Top=241,Width=174,Height=37,Text=positive,BackColor=Blue,ForeColor=Color.White,FlatStyle=FlatStyle.Flat};
            ok.FlatAppearance.BorderSize=0;
            f.Controls.Add(cancel);f.Controls.Add(ok);f.CancelButton=cancel;
            cancel.Click+=(s,e)=>f.Close();
            ok.Click+=(s,e)=>act(f);
            f.Shown+=(s,e)=>cancel.Focus();
            return f;
        }
        Form Welcome() {
            var f=new Form {Text=Product,Icon=ProductIcon,StartPosition=FormStartPosition.CenterScreen,
                FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=true,
                ClientSize=new Size(490,242),BackColor=Color.White,Font=new Font("Segoe UI",10),
                AutoScaleMode=AutoScaleMode.Dpi,ForeColor=Color.FromArgb(12,30,66)};
            var logo=new PictureBox {Left=26,Top=27,Width=40,Height=40,SizeMode=PictureBoxSizeMode.Zoom,
                Image=new Icon(ProductIcon,48,48).ToBitmap()};
            f.Controls.Add(logo);
            heading=new Label {Left=80,Top=30,Width=395,Height=44,Font=new Font("Segoe UI",15,FontStyle.Bold)};
            f.Controls.Add(heading);
            explanation=new Label {Left=26,Top=86,Width=438,Height=78,Font=new Font("Segoe UI",11),
                ForeColor=Color.FromArgb(47,64,92)};
            f.Controls.Add(explanation);
            action=new Button {Left=26,Top=175,Width=438,Height=42,FlatStyle=FlatStyle.Flat,
                Font=new Font("Segoe UI",10,FontStyle.Bold),BackColor=Blue,ForeColor=Color.White};
            action.FlatAppearance.BorderSize=0;
            action.Click+=(s,e)=>{action.Enabled=false;Send(new {action="connect"});};
            f.Controls.Add(action);f.AcceptButton=action;
            f.FormClosed+=(s,e)=>{pairing=null;if(status.Text!="Online") Stop();};
            UpdateWelcome("welcome");
            return f;
        }
        void ShowWelcome(string state) {
            if(pairing==null) {pairing=Welcome();pairing.Show();}
            UpdateWelcome(state);
            pairing.Activate();
        }
        void UpdateWelcome(string state) {
            bool waiting=state=="waiting";
            bool retry=state=="retry" || state=="expired";
            heading.Text=waiting?T("Im Browser bestätigen","Confirm in your browser"):
                retry?T("Noch nicht verbunden","Not connected yet"):T("Diesen PC verbinden","Connect this PC");
            explanation.Text=waiting
                ? T("Bestätige die Verbindung in Pinbase. Dieses Fenster schließt sich danach automatisch.",
                    "Confirm the connection in Pinbase. This window will close automatically.")
                : state=="expired"
                ? T("Die Anfrage ist abgelaufen. Starte die Verbindung noch einmal.",
                    "The request expired. Start a new connection to try again.")
                : retry
                ? T("Pinbase ist nicht erreichbar. Prüfe deine Internetverbindung und versuche es erneut.",
                    "Could not reach Pinbase. Check your internet connection and try again.")
                : T("Verbinde diesen PC mit deinem Pinbase-Konto. Im Browser bestätigst du die Verbindung. Du entscheidest danach, in welchen Ordnern Codex arbeiten darf.",
                    "Connect this PC to your Pinbase account. Confirm in your browser, then choose which folders Codex can work in.");
            action.Text=waiting?T("Browser erneut öffnen","Reopen browser"):
                retry?T("Erneut versuchen","Try again"):T("Mit Pinbase verbinden","Connect to Pinbase");
            action.Enabled=true;
        }
        void Ask(Dictionary<string,object> m) {
            string id=(string)m["id"],request=(string)m["request"],folder=(string)m["folder"];
            bool pick=(bool)m["pick"];
            string title=T("Für Codex freigeben? ","Allow Codex tasks? ")+(string)m["title"];
            var f=Dialog(title,T("Codex darf Pinbase-Aufträge in diesem Ordner annehmen, Rückfragen stellen und Ergebnisse melden. Andere Berechtigungen bleiben unverändert.",
              "Codex can accept Pinbase tasks in this folder, ask questions and report results. All other permissions stay unchanged."),folder,
              pick?T("Ordner auswählen …","Choose folder…"):T("Freigeben","Allow"), form=>{
                string chosen=null;
                if(pick) {
                    using(var dialog=new FolderBrowserDialog {Description=folder,ShowNewFolderButton=false}) {
                        if(dialog.ShowDialog(form)!=DialogResult.OK || form.IsDisposed) return;
                        chosen=dialog.SelectedPath;
                    }
                    if(MessageBox.Show(T("Diesen Ordner freigeben?","Allow this folder?")+"\n\n"+chosen,Product,
                        MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return;
                }
                form.Tag=true;
                Send(new {action="allow",id=id,request=request,folder=chosen});
                form.Close();
            });
            prompts.Add(request,f);
            Info(T("Bitte prüfe den Ordner im Freigabefenster.","Check the folder in the approval window."));
            f.FormClosed+=(s,e)=>{
                prompts.Remove(request);
                if(f.Tag==null) Send(new {action="deny",id=id,request=request});
            };
            f.Show();
        }
    }
}
