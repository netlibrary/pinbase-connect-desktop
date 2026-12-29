using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Windows.Media.Imaging;

[assembly: AssemblyTitle("Pinbase Desktop")]

namespace Pinbase {
    sealed class ConnectDesktop : ApplicationContext {
        const string Product = "Pinbase Desktop";
        static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pinbase", "Connect Desktop");
        static readonly string[] Modules = {"desktop.mjs", "pairing.mjs", "device.mjs", "pinbase.mjs", "task-channel.mjs", "process-tree.mjs", "agents.mjs", "agent-states.mjs", "agent-access.mjs", "access-helper.mjs", "claude-run.mjs", "connect.mjs", "codex-client.mjs", "admin.mjs","mcp-setup.mjs","mcp-bridge.mjs","hooks.mjs","hook-file.mjs","hook-orders.mjs","hook-rules.mjs","hook-guard.mjs","hook-runs.mjs","hook-foreign.mjs","hook-kept.mjs","hook-compare.mjs"};
        static readonly bool German = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "de";
        static string T(string de, string en) { return German ? de : en; }
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly Control ui = new Control();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly TrayMenu menu;
        readonly Autostart autostart;
        AutostartDialog autostartQuestion;
        // Started by Windows: the welcome window waits until the user clicks the icon.
        bool quiet;
        string held;
        McpDialog setup;
        HooksDialog hooks;
        // Open orders for hooks, oldest first. One dialog is shown at a time.
        readonly List<HookDialog> orders=new List<HookDialog>();
        // A click on a kept hook waits for its question.
        bool clicked;
        // The window is there as soon as somebody is connected or something is kept.
        HooksDialog HookWindow(){
            return hooks??(hooks=new HooksDialog(T,ProductIcon,(show,accept)=>Send(new {action="hooksSave",show=show,accept=accept}),
                (actionName,id)=>{clicked=true;Send(new {action=actionName,id=id});}));
        }
        void HookMessage(Dictionary<string,object> msg){
            string id=(string)msg["id"];
            var order=orders.FirstOrDefault(o=>o.Id==id);
            object value;
            bool local=msg.TryGetValue("local",out value) && (bool)value,first=order==null;
            if(first){
                // For a click there can be an answer without a question: why it does not work.
                if((string)msg["state"]!="ask" && !local)return;
                order=new HookDialog(id,T,ProductIcon,(actionName,hash)=>Send(hash==null
                    ? (object)new {action=actionName,id=id} : new {action=actionName,id=id,hash=hash}),SyncHooks);
                orders.Add(order);
            }
            order.Render(msg);
            // The answer to a click comes to the front. Everything else waits for its turn.
            if(local && (first || clicked)){clicked=false;OpenHook(order);}
            SyncHooks();
        }
        // Every order that waits for an answer has a row. Closing a dialog brings up the next one not seen yet.
        void SyncHooks(){
            foreach(var order in orders.ToArray()){
                var each=order;
                if(each.Waiting && each.RemoveRow==null) each.RemoveRow=menu.AddHook(each.Name,()=>OpenHook(each));
                if(!each.Waiting && each.RemoveRow!=null){each.RemoveRow();each.RemoveRow=null;}
                if(each.Over && !each.Shown){orders.Remove(each);each.Dispose();}
            }
            if(stopping || orders.Any(o=>o.Shown))return;
            var next=orders.FirstOrDefault(o=>o.Waiting && !o.Seen);
            if(next!=null)next.Open(tray.Visible);
        }
        void OpenHook(HookDialog order){
            foreach(var other in orders)if(other!=order)other.Put();
            order.Open(tray.Visible);
        }
        void EndSetup(){
            if(setup!=null)setup.Dispose();
            setup=null;menu.SetMcp(null,null,null);
        }
        void SetupMessage(Dictionary<string,object> msg){
            string id=(string)msg["id"];
            bool first=setup==null || setup.Id!=id;
            if(first){
                EndSetup();
                setup=new McpDialog(id,T,ProductIcon,actionName=>Send(new {action=actionName,id=id}),EndSetup);
            }
            setup.Render(msg);
            menu.SetMcp(setup.Label,setup.Description,setup.Open);
            if(first)setup.Open();
        }
        readonly Dictionary<string, ApprovalDialog> prompts = new Dictionary<string, ApprovalDialog>();
        readonly Action<Form> focusApproval;
        string approvalNotice;
        readonly Process worker = new Process();
        bool stopping, checking, downloading;
        readonly System.Windows.Forms.Timer updates=new System.Windows.Forms.Timer {Interval=4*60*60*1000};
        static readonly string UpdateFolder=Path.Combine(Root,"Updates");
        DateTime nextCheck;
        ConnectorUpdate offer;
        ConnectorUpdate.Package pendingUpdate;
        Label heading, explanation;
        Button action;
        Form pairing;
        static readonly Icon ProductIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        static readonly Color Blue = Color.FromArgb(43,98,230);

        static Autostart OwnAutostart() { return new Autostart(Microsoft.Win32.Registry.CurrentUser,Application.ExecutablePath); }

        [STAThread]
        static int Main(string[] args) {
            var exe = Assembly.GetExecutingAssembly();
            // The installer calls this when the app is removed, not for an update.
            if(args.Length==1 && args[0]==Autostart.Forget) {
                try { OwnAutostart().Clear(); return 0; } catch { return 1; }
            }
            bool byWindows=args.Length==1 && args[0]==Autostart.Argument;
            if (args.Length == 1 && args[0] == "--check") {
                foreach (string m in Modules) if (exe.GetManifestResourceInfo(m) == null) return 1;
                using(var test=new ConnectDesktop(FocusApproval,OwnAutostart())) {
                    if(!test.ui.IsHandleCreated) return 2;
                    if(!test.menu.Check()) return 8;
                    using(var sample=new McpDialog("setup",T,ProductIcon,s=>{},delegate{})) {
                        sample.Render(test.json.Deserialize<Dictionary<string,object>>("{\"title\":\"Pinbase\",\"folder\":\"C:\\\\Test\",\"expires\":1999999999000,\"project\":\"demo\",\"targets\":[{\"tool\":\"codex\",\"state\":\"ready\",\"permissions\":[{\"server\":\"Context7\",\"host\":\"mcp.context7.com\",\"read\":true,\"probe\":\"query-docs\",\"name\":\"tools\"}]}]}"));
                    }
                    using(var sample=new HooksDialog(T,ProductIcon,(show,accept)=>{},(name,id)=>{})) if(!sample.Check()) return 13;
                    using(var sample=new HookDialog("order",T,ProductIcon,(name,hash)=>{},delegate{})) if(!sample.Check()) return 14;
                    using(var sample=new AutostartDialog(T,ProductIcon,on=>{})) if(!sample.Check()) return 15;
                    test.OnMessage("{\"type\":\"grants\",\"items\":[{\"id\":\"a\",\"folder\":\"C:\\\\Test\"}]}");
                    if(test.menu.GrantCount!=1) return 3;
                    using(var welcome=test.Welcome()) {
                        if(welcome.Visible || welcome.Controls.Count!=4 || test.action==null) return 6;
                        foreach(Control c in welcome.Controls) if(c is TextBox) return 7;
                        var logo=welcome.Controls.OfType<PictureBox>().Single();
                        foreach(int size in new[]{16,20,24,32,40,48,50,60,64,70,80,96,100,120,128,160,256,40}) {
                            logo.Size=new Size(size,size);
                            if(logo.Image==null || logo.Image.Size!=logo.ClientSize) return 9;
                            if(logo.SizeMode!=PictureBoxSizeMode.CenterImage) return 10;
                            if(!CheckMark((Bitmap)logo.Image)) return 11;
                        }
                    }
                    using(var dialog=Dialog("Test","Example","Folder","OK",f=>{})) {
                        if(dialog.Controls.Count!=5 || dialog.Visible) return 4;
                        if(ProductIcon==null || test.tray.Icon!=ProductIcon || dialog.Icon!=ProductIcon) return 5;
                        using(var icon=ProductIcon.ToBitmap()) if(!CheckMark(icon)) return 12;
                    }
                }
                return 0;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool first;
            using (var mutex = new Mutex(true, @"Local\Pinbase.ConnectDesktop",out first)) {
                if (!first && byWindows) return 0;
                if (!first) { MessageBox.Show(T("Pinbase Desktop läuft bereits im Infobereich.","Pinbase Desktop is running in the system tray."), Product); return 0; }
                try {
                    do {
                        using (var app = new ConnectDesktop(byWindows)) {
                            Application.Run(app);
                            if(app.pendingUpdate!=null) {
                                using(var update=app.pendingUpdate) {
                                    try { update.Start(); }
                                    catch {
                                        MessageBox.Show(T("Das Update konnte nicht starten. Die bisherige Version wird neu gestartet.",
                                            "Could not start the update. Restarting the current version."),Product);
                                        app.reload=true;
                                    }
                                }
                            }
                            if (!app.reload) break;
                            // From here on the user asked for the start and sees its window.
                            byWindows=false;
                        }
                    } while(true);
                    return 0;
                } catch(OperationCanceledException) {
                    return 1;
                } catch {
                    MessageBox.Show(T("Pinbase Desktop konnte nicht starten. Installiere es neu. Verbindung und Freigaben bleiben erhalten.",
                                      "Pinbase Desktop could not start. Install it again. Your connection and approvals are kept."),Product);
                    return 1;
                }
            }
        }

        // Hooks and project tools name this path in the files of Claude Code and Codex. An installed Node.js comes
        // first: only an administrator can change it. The included one keeps its path over every update.
        static string FindNode(params string[] paths) {
            return paths.FirstOrDefault(path=>File.Exists(path) && FileVersionInfo.GetVersionInfo(path).FileMajorPart>=22);
        }
        static string Node() {
            string path=FindNode(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Pinbase","Node","node.exe"));
            if(path==null) {
                if(MessageBox.Show(T("Pinbase Desktop ist nicht vollständig. Installiere es neu. Verbindung und Freigaben bleiben erhalten.\n\nDownloadseite öffnen?",
                    "Pinbase Desktop is incomplete. Install it again. Your connection and approvals are kept.\n\nOpen the download page?"),Product,MessageBoxButtons.YesNo)==DialogResult.Yes)
                    Process.Start(T("https://pinbase.app/downloads","https://pinbase.app/en/downloads"));
                throw new OperationCanceledException();
            }
            return path;
        }

        ConnectDesktop(Action<Form> focus,Autostart start) {
            autostart=start;
            ui.CreateControl();
            focusApproval=focus;
            tray.Icon=ProductIcon;
            tray.BalloonTipTitle=Product;
            tray.BalloonTipIcon=ToolTipIcon.Info;
            tray.BalloonTipClicked+=(s,e)=> {
                if(approvalNotice!=null) OpenApproval(approvalNotice);
            };
            menu=new TrayMenu(T,actionName=>Send(new {action=actionName}),
                ()=>Process.Start("https://pinbase.app/app/memory/systems/computers"),Stop,ApplyUpdate,ToggleAutostart);
        }
        ConnectDesktop(bool byWindows) : this(FocusApproval,OwnAutostart()) {
            quiet=byWindows;
            string node=Node();
            string folder=Path.Combine(Root,Assembly.GetExecutingAssembly().GetName().Version.ToString(3));
            Directory.CreateDirectory(folder);
            foreach (string m in Modules) {
                using (var source=Assembly.GetExecutingAssembly().GetManifestResourceStream(m))
                using (var output=File.Create(Path.Combine(folder,m))) source.CopyTo(output);
            }
            tray.Text=Product;
            tray.MouseClick+=(s,e)=> {
                if(e.Button==MouseButtons.Left && held!=null) ShowWelcome(held);
                else if(e.Button==MouseButtons.Left && pairing!=null) pairing.Activate();
                else { ShowAutostart(); menu.Toggle(); if(menu.Visible) CheckUpdate(); }
            };
            tray.Visible=true;
            worker.StartInfo=new ProcessStartInfo(node,"desktop.mjs "+T("de","en")) {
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
                if(pendingUpdate!=null && worker.ExitCode!=0) {
                    pendingUpdate.Dispose();
                    pendingUpdate=null;
                    reload=true;
                    MessageBox.Show(T("Aufträge konnten nicht sauber beendet werden. Die bisherige Version startet erneut.",
                        "Tasks could not finish cleanly. Restarting the current version."),Product);
                }
                if(!stopping) {
                    var retry=MessageBox.Show(T("Die Verbindung wurde getrennt. Erneut verbinden?", "Disconnected. Connect again?"),Product,MessageBoxButtons.YesNo);
                    reload=retry==DialogResult.Yes;
                }
                ExitThread();
            });
            worker.Start();
            write=line=> {
                if(worker.HasExited) return;
                try { worker.StandardInput.WriteLine(line);worker.StandardInput.Flush(); } catch(IOException) {}
            };
            worker.BeginOutputReadLine();
            worker.BeginErrorReadLine();
            updates.Tick+=(s,e)=>CheckUpdate();
            updates.Start();
            Post(CheckUpdate);
        }

        async void CheckUpdate() {
            if(stopping || checking || downloading || DateTime.UtcNow<nextCheck) return;
            checking=true;
            nextCheck=DateTime.UtcNow.AddMinutes(15);
            try {
                ConnectorUpdate.Cleanup(UpdateFolder);
                var latest=await ConnectorUpdate.Latest();
                if(!stopping && !downloading) {
                    offer=latest;
                    menu.SetUpdate(latest==null ? null : latest.Version.ToString(3),"available");
                }
            } catch {
                // A failed version check must not interrupt a connection.
                nextCheck=DateTime.UtcNow.AddMinutes(1);
            } finally { checking=false; }
        }

        async void ApplyUpdate() {
            if(stopping || downloading || offer==null) return;
            var target=offer;
            downloading=true;
            menu.SetUpdate(target.Version.ToString(3),"loading");
            try {
                var ready=await target.Fetch(UpdateFolder);
                if(stopping) { ready.Dispose(); return; }
                pendingUpdate=ready;
                menu.SetUpdate(target.Version.ToString(3),"waiting");
                Stop();
            } catch {
                if(!stopping) {
                    nextCheck=DateTime.MinValue;
                    menu.SetUpdate(target.Version.ToString(3),"failed");
                    if(!menu.Visible) Info(T("Update fehlgeschlagen. Im Menü kannst du es erneut versuchen.",
                                             "Update failed. Try again from the menu."));
                }
            } finally { downloading=false; }
        }

        void AdminEvent(string state,string reason) {
            if(reason==null) {
                menu.SetAdmin(state,null);
                if(state=="open") {
                    try { Process.Start("http://127.0.0.1:5100/"); }
                    catch {
                        Send(new {action="adminClose"});
                        MessageBox.Show(T("Der Browser konnte nicht geöffnet werden. Prüfe deinen Standardbrowser.",
                            "Could not open the browser. Check your default browser."), Product);
                    }
                }
                return;
            }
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
            menu.SetAdmin(state,message);
            if(!menu.Visible) Info(message);
        }

        void ShowAutostart() {
            try { menu.SetAutostart(autostart.On); } catch { menu.SetAutostart(null); }
        }
        void SwitchAutostart(bool on) {
            try { autostart.Set(on); }
            catch { MessageBox.Show(T("Änderung nicht gespeichert. Prüfe die lokalen Rechte.","Change not saved. Check local permissions."),Product); }
            ShowAutostart();
        }
        void ToggleAutostart() {
            bool blocked=false,on=false;
            try { blocked=autostart.Blocked;on=autostart.On; } catch {}
            if(!blocked) { SwitchAutostart(!on); return; }
            menu.Hide();
            if(MessageBox.Show(T("In Windows ist der automatische Start von Pinbase Desktop ausgeschaltet. Du kannst ihn nur dort wieder einschalten.\n\nWindows-Einstellungen öffnen?",
                "Windows has automatic start turned off for Pinbase Desktop. You can only turn it on again there.\n\nOpen Windows Settings?"),Product,MessageBoxButtons.YesNo)!=DialogResult.Yes) return;
            // Windows lists the entry only if there is one.
            SwitchAutostart(true);
            try { Process.Start("ms-settings:startupapps"); } catch {}
        }
        // Once per Windows user, after the connection stands. A folder approval or a hook goes first.
        void AskAutostart() {
            if(autostartQuestion!=null || prompts.Count>0 || orders.Count>0 || setup!=null) return;
            try {
                if(!autostart.Open) return;
                // Noted before the question, so that a failure cannot bring it back at every start.
                autostart.Asked();
            } catch { return; }
            autostartQuestion=new AutostartDialog(T,ProductIcon,on=>{
                autostartQuestion=null;
                if(on) SwitchAutostart(true);
            });
            if(tray.Visible) autostartQuestion.Open();
        }

        bool reload;
        void Post(Action callback) {
            if(!ui.IsDisposed && ui.IsHandleCreated) ui.BeginInvoke(callback);
        }
        Action<string> write;
        void Send(object message) {
            if(write==null) return;
            // Keep the entire wire message ASCII even on Windows consoles with a legacy code page.
            string data=json.Serialize(message);
            var line=new StringBuilder();
            foreach(char c in data) if(c>127) line.Append("\\u"+((int)c).ToString("x4")); else line.Append(c);
            write(line.ToString());
        }
        void Stop() {
            if(stopping) return;
            stopping=true;
            menu.SetAdmin("hidden",null);
            menu.SetStatus(false,T("Beenden …","Stopping…"));
            Send(new {action="stop"});
        }
        protected override void ExitThreadCore() {
            EndSetup();
            if(autostartQuestion!=null) autostartQuestion.Dispose();
            if(hooks!=null) hooks.Dispose();
            foreach(var order in orders) order.Dispose();
            orders.Clear();
            updates.Dispose();
            tray.Visible=false;
            foreach(var f in prompts.Values.ToArray()) f.Dispose();
            if(pairing!=null) pairing.Dispose();
            tray.Dispose(); menu.Dispose(); worker.Dispose(); ui.Dispose();
            base.ExitThreadCore();
        }
        // Hands the message to Windows. False without an icon it could come from.
        Func<NotifyIcon,bool> balloon=icon=>{
            if(!icon.Visible) return false;
            icon.ShowBalloonTip(7000);
            return true;
        };
        bool Info(string text, string request=null, string title=Product) {
            approvalNotice=request;
            tray.BalloonTipTitle=title;
            tray.BalloonTipText=text;
            return balloon(tray);
        }
        void OnMessage(string line) {
            if(stopping) return;
            var m=json.Deserialize<Dictionary<string,object>>(line);
            string notice=prompts.Count==0 && m.ContainsKey("notice") ? m["notice"] as string : null;
            switch((string)m["type"]) {
                case "welcome": case "retry": case "expired":
                    if(!quiet) { ShowWelcome((string)m["type"]); break; }
                    held=(string)m["type"];
                    menu.SetStatus(false,T("Nicht verbunden","Not connected"));
                    break;
                case "browser":
                    string link=(string)m["url"];
                    if(!link.StartsWith("https://pinbase.app/app/connect#desktop/",StringComparison.Ordinal)) break;
                    ShowWelcome("waiting");
                    try {Process.Start(link);} catch {ShowWelcome("retry");}
                    break;
                case "online":
                    if(notice=="paired") Info(T("Rechner verbunden. Freigaben verwaltest du hier im Infobereich.",
                                              "Computer connected. Manage folder approvals here in the system tray."));
                    menu.SetStatus(true,"Online");
                    quiet=false;held=null;
                    if(pairing!=null) pairing.Close();
                    AskAutostart();
                    break;
                case "offline":
                    menu.SetStatus(false,"Offline");
                    menu.SetAdmin("hidden",null);
                    if(notice=="unavailable") Info(T("Seit mindestens 5 Minuten keine Verbindung zu Pinbase. Prüfe deine Internetverbindung. Der Connector versucht es weiter.",
                                                    "No connection to Pinbase for at least 5 minutes. Check your internet connection. The connector will keep trying."));
                    break;
                case "admin":
                    AdminEvent((string)m["state"],m.ContainsKey("reason") ? (string)m["reason"] : null);
                    break;
                case "mcp": SetupMessage(m);break;
                case "hooks":
                    HookWindow().SetSaved((bool)m["show"],(bool)m["accept"]);
                    menu.SetHooks((bool)m["show"],hooks.Open);
                    if(!(bool)m["accept"]) foreach(var order in orders) order.Refused(true);
                    break;
                case "hooksKept":
                    clicked=false;
                    HookWindow().SetKept((System.Collections.IEnumerable)m["items"]);
                    if(!hooks.Connected) menu.SetHooks(null,hooks.HasKept ? hooks.Open : (Action)null);
                    break;
                case "refuseError":
                    if(hooks!=null) hooks.Refused();
                    if(orders.Count(o=>o.Refused(false))==0) Info(T("Gerade werden keine Hooks aus Pinbase angenommen. Das ließ sich aber nicht speichern. Prüfe die lokalen Rechte.",
                        "Hooks from Pinbase are not accepted right now, but that could not be saved. Check local permissions."));
                    break;
                case "hook": HookMessage(m);break;
                case "hookEnd":
                    var ended=orders.FirstOrDefault(o=>o.Id==(string)m["id"]);
                    if(ended!=null) {ended.End();SyncHooks();}
                    break;
                case "notice":
                    // Only one balloon is visible. An open folder approval keeps it. Only what was shown counts as a run.
                    if(prompts.Count==0 && Info((string)m["moment"]=="done" ? T("Der Agent hat geantwortet.","The agent has answered.")
                        : T("Der Agent wartet auf dein Ja.","The agent is waiting for your yes."),null,HookDialog.ToolName((string)m["tool"])))
                        Send(new {action="noticed",tool=m["tool"],moment=m["moment"]});
                    break;
                case "mcpEnd": if(setup!=null && setup.Id==(string)m["id"]) EndSetup();break;
                case "ask": Ask(m);break;
                case "cancel":
                    ApprovalDialog f;
                    if(prompts.TryGetValue((string)m["request"],out f)) f.CancelRequest();
                    break;
                case "grants":
                    menu.SetGrants((System.Collections.IEnumerable)m["items"],(id,folder)=> {
                        if(MessageBox.Show(T("Freigabe für neue Aufträge widerrufen?","Revoke approval for new tasks?")+"\n\n"+folder,
                            Product,MessageBoxButtons.YesNo, MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)
                            Send(new {action="revoke",id=id});
                    });
                    break;
                case "folderError": Info(T("Der gewählte Ordner stimmt nicht überein. Fordere die Freigabe erneut an.",
                    "Folder mismatch. Request approval again."));break;
                case "saveError": Info(T("Änderung nicht gespeichert. Prüfe die lokalen Rechte.",
                    "Change not saved. Check local permissions."));break;
            }
        }

        sealed class ApprovalDialog : Form {
            public long Expires;
            public bool Expired { get { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=Expires; } }
            public void CancelRequest() { Tag=true; Close(); }
        }
        static ApprovalDialog Dialog(string title,string details,string value,string positive,Action<ApprovalDialog> act) {
            var f=new ApprovalDialog {Text=Product+T(" – Ordnerfreigabe"," – Folder approval"),Icon=ProductIcon,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,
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
        // The free-standing P fills most of the height and leaves the background transparent.
        static bool CheckMark(Bitmap image) {
            int top=image.Height, bottom=-1, transparent=0;
            for(int y=0;y<image.Height;y++) {
                for(int x=0;x<image.Width;x++) {
                    int alpha=image.GetPixel(x,y).A;
                    if(alpha==0) transparent++;
                    if(alpha<128) continue;
                    top=Math.Min(top,y);
                    bottom=y;
                }
            }
            return transparent>image.Width*image.Height*0.4 && bottom-top+1>=image.Height*0.8;
        }

        // ExtractAssociatedIcon returns a single shell-sized icon. The dialog needs all ICO frames.
        static Bitmap WelcomeImage(int size) {
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("pinbase.ico")) {
                var frames=new IconBitmapDecoder(stream,BitmapCreateOptions.None,BitmapCacheOption.OnLoad)
                    .Frames.OrderBy(frame=>frame.PixelWidth).ToArray();
                BitmapSource source=frames.FirstOrDefault(frame=>frame.PixelWidth>=size) ?? frames.Last();
                if(source.PixelWidth!=size) {
                    double scale=(double)size/source.PixelWidth;
                    source=new TransformedBitmap(source,new System.Windows.Media.ScaleTransform(scale,scale));
                }
                var pixels=new FormatConvertedBitmap(source,System.Windows.Media.PixelFormats.Pbgra32,null,0);
                var image=new Bitmap(size,size,PixelFormat.Format32bppPArgb);
                var data=image.LockBits(new Rectangle(0,0,size,size),ImageLockMode.WriteOnly,image.PixelFormat);
                try { pixels.CopyPixels(System.Windows.Int32Rect.Empty,data.Scan0,data.Stride*size,data.Stride); }
                finally { image.UnlockBits(data); }
                return image;
            }
        }
        static void UpdateLogo(PictureBox logo) {
            int size=Math.Min(logo.ClientSize.Width,logo.ClientSize.Height);
            var old=logo.Image;
            if(size<=0 || (old!=null && old.Width==size)) return;
            logo.Image=WelcomeImage(size);
            if(old!=null) old.Dispose();
        }
        Form Welcome() {
            var f=new Form {Text=Product,Icon=ProductIcon,StartPosition=FormStartPosition.CenterScreen,
                FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=true,
                ClientSize=new Size(490,242),BackColor=Color.White,Font=new Font("Segoe UI",10),
                ForeColor=Color.FromArgb(12,30,66)};
            f.SuspendLayout();
            f.AutoScaleMode=AutoScaleMode.Dpi;
            f.AutoScaleDimensions=new SizeF(96,96);
            var logo=new PictureBox {Left=26,Top=27,Width=40,Height=40,SizeMode=PictureBoxSizeMode.CenterImage};
            logo.SizeChanged+=(s,e)=>UpdateLogo(logo);
            logo.Disposed+=(s,e)=>{if(logo.Image!=null) logo.Image.Dispose();};
            UpdateLogo(logo);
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
            f.FormClosed+=(s,e)=>{pairing=null;if(!menu.Online) Stop();};
            UpdateWelcome("welcome");
            f.ResumeLayout(true);
            return f;
        }
        void ShowWelcome(string state) {
            quiet=false;held=null;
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
                : T("Verbinde diesen PC mit Pinbase Agents. Im Browser bestätigst du die Verbindung. Du entscheidest danach, in welchen Ordnern Codex arbeiten darf.",
                    "Connect this PC to Pinbase Agents. Confirm in your browser, then choose which folders Codex can work in.");
            action.Text=waiting?T("Browser erneut öffnen","Reopen browser"):
                retry?T("Erneut versuchen","Try again"):T("Mit Pinbase verbinden","Connect to Pinbase");
            action.Enabled=true;
        }
        static void FocusApproval(Form form) {
            if(form.WindowState==FormWindowState.Minimized) form.WindowState=FormWindowState.Normal;
            if(!form.Visible) form.Show();
            if(!Screen.AllScreens.Any(s=>s.WorkingArea.IntersectsWith(form.Bounds))) {
                var area=Screen.FromPoint(Cursor.Position).WorkingArea;
                form.Location=new Point(area.Left+(area.Width-form.Width)/2,area.Top+(area.Height-form.Height)/2);
            }
            // Windows can leave a background dialog behind the browser even after a tray click.
            form.TopMost=true;
            try {
                form.BringToFront();
                form.Activate();
            } finally { form.TopMost=false; }
        }
        void OpenApproval(string request) {
            if(stopping) return;
            ApprovalDialog form;
            if(prompts.TryGetValue(request,out form) && !form.IsDisposed && !form.Expired) {
                focusApproval(form);
                return;
            }
            Info(T("Diese Anfrage ist nicht mehr offen. Bei Bedarf in Pinbase erneut „Freigeben“ wählen.",
                   "This request is no longer pending. Select “Allow” in Pinbase to request it again if needed."));
        }
        void Ask(Dictionary<string,object> m) {
            string id=(string)m["id"],request=(string)m["request"],folder=(string)m["folder"];
            long expires=Convert.ToInt64(m["expires"]);
            long remaining=expires-DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(remaining<=0 || prompts.ContainsKey(request)) return;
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
                    if(MessageBox.Show(form,T("Diesen Ordner freigeben?","Allow this folder?")+"\n\n"+chosen,Product,
                        MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return;
                }
                if(stopping || form.IsDisposed || form.Expired || form.Tag!=null) return;
                form.Tag=true;
                Send(new {action="allow",id=id,request=request,folder=chosen});
                form.Close();
            });
            f.Expires=expires;
            prompts.Add(request,f);
            var remove=menu.AddApproval((string)m["title"],folder,()=>OpenApproval(request));
            var timer=new System.Windows.Forms.Timer {Interval=(int)Math.Min(int.MaxValue,remaining)};
            timer.Tick+=(s,e)=>f.CancelRequest();
            f.Disposed+=(s,e)=>{
                timer.Dispose();
                remove();
                prompts.Remove(request);
            };
            f.FormClosed+=(s,e)=>{
                if(f.Tag==null && !f.Expired) Send(new {action="deny",id=id,request=request});
            };
            timer.Start();
            if(tray.Visible) f.Show();
            Info(T("Klicke hier, um die Ordnerfreigabe zu öffnen. Prüfe den Pfad und bestätige ihn im Fenster.",
                   "Click to open the folder approval. Check the path and confirm it in the window."),request);
        }
    }
}
