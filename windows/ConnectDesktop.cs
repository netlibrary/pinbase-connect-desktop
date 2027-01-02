using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Pinbase Desktop")]

namespace Pinbase {
    sealed class ConnectDesktop : ApplicationContext {
        const string Product = "Pinbase Desktop";
        static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pinbase", "Connect Desktop");
        static readonly string[] Modules = {"desktop.mjs","claude-setup.mjs","claude-access.mjs","pinbase-claude-link.mjs", "pairing.mjs", "device.mjs", "pinbase.mjs", "task-channel.mjs", "chat-calls.mjs", "chat-states.mjs", "process-tree.mjs", "agents.mjs", "agent-states.mjs", "agent-access.mjs", "access-helper.mjs", "claude-run.mjs", "connect.mjs", "activity.mjs", "command-kind.mjs", "codex-client.mjs", "admin.mjs","mcp-setup.mjs","mcp-bridge.mjs","hooks.mjs","hook-file.mjs","hook-orders.mjs","hook-rules.mjs","hook-guard.mjs","hook-runs.mjs","hook-foreign.mjs","hook-kept.mjs","hook-compare.mjs"};
        static readonly bool German = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "de";
        static string T(string de, string en) { return German ? de : en; }
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly Control ui = new Control();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly TrayMenu menu;
        readonly Autostart autostart;
        readonly NotificationPreferences notifications;
        readonly WindowsNotifications windows;
        Func<string,string,Action,bool> notify;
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
        // A request received in quiet mode stays in the menu without popping up later.
        void SyncHooks(){
            foreach(var order in orders.ToArray()){
                var each=order;
                if(notifications.Quiet)each.AutoOpen=false;
                if(each.Waiting && each.RemoveRow==null) each.RemoveRow=menu.AddHook(each.Name,()=>OpenHook(each));
                if(!each.Waiting && each.RemoveRow!=null){each.RemoveRow();each.RemoveRow=null;}
                if(each.Over && !each.Shown){orders.Remove(each);each.Dispose();}
            }
            if(stopping || orders.Any(o=>o.Shown))return;
            var next=orders.FirstOrDefault(o=>o.Waiting && o.AutoOpen);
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
            if(first && !notifications.Quiet)setup.Open();
        }
        readonly Agents agents=new Agents();
        AgentsDialog agentsWindow;
        FoldersDialog folders;
        // Requests for folders, oldest first. One dialog is shown at a time.
        readonly List<FolderDialog> prompts=new List<FolderDialog>();
        // A folder that is already allowed, opened to change it
        FolderDialog change;
        // Whether Pinbase takes an approval for Claude Code. Until it says so, a check of the app on this PC counts.
        bool? claudeKnown;
        bool ClaudeAvailable { get { return claudeKnown ?? agents.Of("claude")!=null; } }
        // After a new connection the agents come next, once no request is in the way.
        bool greet;
        readonly Process worker = new Process();
        Job job;
        bool stopping, checking, downloading, disconnected;
        readonly System.Windows.Forms.Timer updates=new System.Windows.Forms.Timer {Interval=4*60*60*1000};
        static readonly string UpdateFolder=Path.Combine(Root,"Updates");
        DateTime nextCheck;
        ConnectorUpdate offer;
        ConnectorUpdate.Package pendingUpdate;
        ConnectDialog pairing;
        // The chats go on when this instance ends and the next one takes over. null only in checks
        static ChatHost chats;
        // A start by hand opens the chats once it is known that this PC is connected.
        bool byHand;
        bool paired;
        RegisteredWaitHandle listening;
        static readonly Icon ProductIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

        static Autostart OwnAutostart() { return new Autostart(Microsoft.Win32.Registry.CurrentUser,Application.ExecutablePath); }

        [STAThread]
        static int Main(string[] args) {
            // The worker starts Claude Code this way.
            if(args.Length>1 && args[0]==Starter.Argument) {
                try { return Starter.Run(Environment.CommandLine); } catch { return 1; }
            }
            var exe = Assembly.GetExecutingAssembly();
            // The installer calls this when the app is removed, not for an update.
            if(args.Length==1 && args[0]==Autostart.Forget) {
                try { OwnAutostart().Clear(); return 0; } catch { return 1; }
            }
            // Windows starts the app this way, and so does the installer after an update.
            bool byWindows=args.Length==1 && args[0]==Autostart.Argument;
            if (args.Length == 1 && args[0] == "--check") {
                foreach (string m in Modules) if (exe.GetManifestResourceInfo(m) == null) return 1;
                if(!ChatHost.Check()) return 19;
                using(var test=new ConnectDesktop(new Autostart(null,""))) {
                    if(!test.ui.IsHandleCreated) return 2;
                    if(!test.menu.Check()) return 8;
                    using(var sample=new McpDialog("setup",T,ProductIcon,s=>{},delegate{})) {
                        sample.Render(test.json.Deserialize<Dictionary<string,object>>("{\"title\":\"Pinbase\",\"folder\":\"C:\\\\Test\",\"expires\":1999999999000,\"project\":\"demo\",\"targets\":[{\"tool\":\"codex\",\"state\":\"ready\",\"permissions\":[{\"server\":\"Context7\",\"host\":\"mcp.context7.com\",\"read\":true,\"probe\":\"query-docs\",\"name\":\"tools\"}]}]}"));
                    }
                    using(var sample=new HooksDialog(T,ProductIcon,(show,accept)=>{},(name,id)=>{})) if(!sample.Check()) return 13;
                    using(var sample=new HookDialog("order",T,ProductIcon,(name,hash)=>{},delegate{})) if(!sample.Check()) return 14;
                    using(var sample=new AutostartDialog(T,ProductIcon,on=>{})) if(!sample.Check()) return 15;
                    using(var sample=new AgentsDialog(T,ProductIcon,new Agents(),delegate{},delegate{},delegate{})) if(!sample.Check()) return 16;
                    foreach(string item in new[]{"\"request\":\"r\",\"pick\":false,\"expires\":1999999999000","\"codex\":true,\"claude\":\"read\""})
                        using(var sample=new FolderDialog(T,ProductIcon,new Agents(),test.json.Deserialize<Dictionary<string,object>>("{\"id\":\"a\",\"title\":\"demo\",\"folder\":\"C:\\\\Test\","+item+"}"),true,m=>{},(w,f)=>null,delegate{},delegate{}))
                            if(!sample.Check()) return 17;
                    using(var sample=new FoldersDialog(T,ProductIcon,m=>{},delegate{},delegate{})) if(!sample.Check()) return 18;
                    using(var sample=new ConnectDialog(T,ProductIcon,delegate{},delegate{},delegate{})) if(!sample.Check()) return 6;
                    test.OnMessage("{\"type\":\"folders\",\"items\":[{\"id\":\"a\",\"title\":\"demo\",\"folder\":\"C:\\\\Test\",\"codex\":true,\"claude\":null}]}");
                    if(test.FolderWindow().Items.Count!=1) return 3;
                    if(ProductIcon==null || test.tray.Icon!=ProductIcon) return 5;
                    using(var icon=ProductIcon.ToBitmap()) if(!CheckMark(icon)) return 12;
                }
                return 0;
            }
            WindowsNotifications.Identify();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool first;
            using (var again = new EventWaitHandle(false,EventResetMode.AutoReset,ChatHost.OpenSignal))
            using (var mutex = new Mutex(true, @"Local\Pinbase.ConnectDesktop",out first)) {
                if (!first && byWindows) return 0;
                if (!first) {
                    // The running app may come to the front in place of this one.
                    Native.AllowSetForegroundWindow(-1);
                    again.Set();
                    return 0;
                }
                bool launch=!byWindows;
                try {
                    string node=Node(),folder=Unpack();
                    WindowsNotifications.Register(Microsoft.Win32.Registry.CurrentUser,ProductIcon,Root);
                    chats=new ChatHost(T,ProductIcon,Root,folder,node,Application.ExecutablePath);
                    do {
                        using (var app = new ConnectDesktop(byWindows,node,folder)) {
                            app.Listen(again);
                            if(launch) app.Launch();
                            launch=false;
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
                } finally { if(chats!=null) chats.Dispose(); }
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

        static string Unpack() {
            string folder=Path.Combine(Root,Assembly.GetExecutingAssembly().GetName().Version.ToString(3));
            Directory.CreateDirectory(folder);
            foreach (string m in Modules) {
                using (var source=Assembly.GetExecutingAssembly().GetManifestResourceStream(m))
                using (var output=File.Create(Path.Combine(folder,m))) source.CopyTo(output);
            }
            ChatHost.Unpack(folder);
            return folder;
        }

        ConnectDesktop(Autostart start) {
            autostart=start;
            notifications=new NotificationPreferences(start.User,()=>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            ui.CreateControl();
            tray.Icon=ProductIcon;
            windows=new WindowsNotifications(Post);
            notify=(title,text,open)=>tray.Visible && windows.Show(title,text,open);
            menu=new TrayMenu(T,actionName=>Send(new {action=actionName}),OpenChats,()=>AgentWindow().Open(tray.Visible,false),
                ()=>FolderWindow().Open(tray.Visible),OpenComputers,Stop,ApplyUpdate,ToggleAutostart);
            menu.BindNotifications(notifications,Silence);
            // Folder approvals take priority here as well.
            if(chats!=null) chats.Enter((title,text,answer,open)=>{ if(prompts.Count==0 && notifications.Allows(answer)) notify(title,text,open); },menu.SetChats);
        }
        ConnectDesktop(bool byWindows,string node,string folder) : this(OwnAutostart()) {
            quiet=byWindows;
            tray.Text=Product;
            tray.MouseClick+=(s,e)=> {
                if(e.Button==MouseButtons.Left && held!=null && !Chatting) ShowWelcome(held);
                else if(e.Button==MouseButtons.Left && pairing!=null) pairing.Activate();
                else { ShowAutostart(); menu.Toggle(); if(menu.Visible) { CheckUpdate(); CheckAgents(); } }
            };
            tray.Visible=true;
            worker.StartInfo=new ProcessStartInfo(node,"desktop.mjs "+T("de","en")+" \""+Application.ExecutablePath+"\"") {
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
                if(!stopping && notifications.Quiet) {WaitForReconnect();return;}
                if(pendingUpdate!=null && worker.ExitCode!=0) {
                    pendingUpdate.Dispose();
                    pendingUpdate=null;
                    reload=true;
                    MessageBox.Show(T("Aufträge konnten nicht sauber beendet werden. Die bisherige Version startet erneut.",
                        "Tasks could not finish cleanly. Restarting the current version."),Product);
                }
                if(!stopping) {
                    var retry=MessageBox.Show(T("Die Verbindung wurde getrennt. Erneut verbinden?", "Disconnected. Connect again?"),Product,MessageBoxButtons.YesNo);
                    reload=reconnect=retry==DialogResult.Yes;
                    if(!reload && Chatting) {WaitForReconnect();return;}
                }
                ExitThread();
            });
            job=new Job();
            worker.Start();
            // Before the worker can have started anything itself
            job.Add(worker.Handle);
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

        // ---- Chats

        // Somebody who uses the chats does not need a connection. For everybody else, the app is only there for that.
        static bool Chatting { get { return chats!=null && chats.Known; } }
        static void OpenChats() { if(chats!=null) chats.Open(); }
        void Listen(EventWaitHandle again) {
            listening=ThreadPool.RegisterWaitForSingleObject(again,(state,timedOut)=>Post(Launch),null,Timeout.Infinite,false);
        }
        // The user started the app, or started it once more. Without a connection, the first time leads to one.
        void Launch() {
            if(stopping) return;
            if(Chatting || paired || disconnected) OpenChats();
            else if(pairing!=null || held!=null) ShowWelcome(held);
            else {byHand=true;quiet=false;}
        }
        void Connected() {
            paired=true;reconnect=false;
            menu.SetConnect(null,null);
            if(!byHand) return;
            byHand=false;
            OpenChats();
        }
        void Hold(string state) {
            held=state;
            menu.SetStatus(false,T("Nicht verbunden","Not connected"));
            if(Chatting) menu.SetConnect(T("Mit Pinbase verbinden","Connect to Pinbase"),()=>ShowWelcome(held));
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
                if(chats!=null && !chats.MayEnd()) {
                    ready.Dispose();
                    menu.SetUpdate(target.Version.ToString(3),"available");
                    return;
                }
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
        // Once per Windows user, after the connection stands. Every other window goes first.
        void AskAutostart() {
            if(notifications.Quiet || autostartQuestion!=null || greet || prompts.Count>0 || change!=null || orders.Count>0 || setup!=null) return;
            if(agentsWindow!=null && agentsWindow.Shown || folders!=null && folders.Shown) return;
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

        // A lost worker normally asks about restarting. In quiet mode the choice waits in the menu.
        void WaitForReconnect() {
            disconnected=true;
            // Release the worker's child processes even if the user never opens the menu again.
            if(job!=null){job.Dispose();job=null;}
            held=null;
            if(pairing!=null){pairing.Dispose();pairing=null;}
            EndSetup();
            CloseFolders();
            if(hooks!=null){hooks.Dispose();hooks=null;}
            foreach(var order in orders)order.Dispose();
            orders.Clear();
            tray.Text=Product+T(" · Getrennt"," · Disconnected");
            menu.Disconnected(()=>{reload=reconnect=true;Stop();});
        }
        bool reload;
        // The user asked for a connection. The next loop shows what it needs.
        static bool reconnect;
        void Post(Action callback) {
            if(ui.IsDisposed || !ui.IsHandleCreated)return;
            try {ui.BeginInvoke(callback);}
            catch(InvalidOperationException) {if(!ui.IsDisposed && ui.IsHandleCreated)throw;}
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
            // A new connection leaves the chats alone. For an update they were asked about before.
            if(chats!=null && !reload) {
                if(pendingUpdate==null && !chats.MayEnd()) return;
                stopping=true;
                chats.End();
            }
            stopping=true;
            if(disconnected){ExitThread();return;}
            menu.SetAdmin("hidden",null);
            menu.SetStatus(false,T("Beenden …","Stopping…"));
            // The worker takes no more answers, it only finishes what is running.
            menu.Finish();
            CloseFolders();
            Send(new {action="stop"});
        }
        protected override void ExitThreadCore() {
            if(listening!=null) listening.Unregister(null);
            if(chats!=null) chats.Leave();
            windows.Hide();
            EndSetup();
            if(autostartQuestion!=null) autostartQuestion.Dispose();
            if(hooks!=null) hooks.Dispose();
            foreach(var order in orders) order.Dispose();
            orders.Clear();
            updates.Dispose();
            tray.Visible=false;
            CloseFolders();
            if(pairing!=null) pairing.Dispose();
            tray.Dispose(); menu.Dispose(); worker.Dispose(); ui.Dispose();
            if(job!=null) job.Dispose();
            base.ExitThreadCore();
        }
        void Silence() {
            windows.Hide();
            greet=false;
            foreach(var prompt in prompts)prompt.AutoOpen=false;
            foreach(var order in orders)order.AutoOpen=false;
        }
        bool Info(string text,string request=null,string title=Product,bool answer=false) {
            if(!notifications.Allows(answer))return false;
            return notify(title,text,request==null ? null : (Action)(()=>OpenApproval(request)));
        }
        void OnMessage(string line) {
            if(disconnected)return;
            var m=json.Deserialize<Dictionary<string,object>>(line);
            if((string)m["type"]=="finishing") menu.SetFinishing((System.Collections.IEnumerable)m["items"]);
            if(stopping) return;
            string notice=prompts.Count==0 && m.ContainsKey("notice") ? m["notice"] as string : null;
            switch((string)m["type"]) {
                case "claudeSetup":
                    if(agentsWindow!=null) agentsWindow.SetupState((string)m["state"],m.ContainsKey("folders") && (bool)m["folders"],m.ContainsKey("messages") && (bool)m["messages"]);
                    break;
                case "claudeEdited":
                    Info(T("Die Dateien von Pinbase für Claude Code wurden geändert und deshalb nicht aktualisiert. Im Menü unter Claude Code kannst du Pinbase neu einrichten.",
                        "The Pinbase files for Claude Code were changed, so they were not updated. Set up Pinbase again under Claude Code in the menu."));
                    break;
                case "claudeBrowser":
                    if(agentsWindow==null || !agentsWindow.AwaitingBrowser)break;
                    string consent=m["url"] as string;
                    if(consent==null || !consent.StartsWith("https://api.pinbase.app/mcp/oauth/authorize?",StringComparison.Ordinal))break;
                    try {Process.Start(consent);} catch {
                        Send(new {action="claudeSetup",step="cancel"});
                        agentsWindow.SetupState("failed",false);
                    }
                    break;
                case "welcome": case "retry": case "expired":
                    byHand=false;
                    if(reconnect || !quiet && (pairing!=null || !notifications.Quiet && !Chatting)) ShowWelcome((string)m["type"]);
                    else Hold((string)m["type"]);
                    break;
                case "browser":
                    string link=(string)m["url"];
                    if(!link.StartsWith("https://pinbase.app/app/connect#desktop/",StringComparison.Ordinal)) break;
                    ShowWelcome("waiting");
                    try {Process.Start(link);} catch {ShowWelcome("retry");}
                    break;
                case "online":
                    if(!menu.Online) CheckAgents();
                    menu.SetStatus(true,T("Verbunden","Connected"));
                    quiet=false;held=null;
                    Connected();
                    if(pairing!=null) {pairing.Dispose();pairing=null;}
                    if(!notifications.Quiet && m.ContainsKey("notice") && m["notice"] as string=="paired") {greet=true;SyncPrompts();}
                    AskAutostart();
                    break;
                case "offline":
                    Connected();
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
                    // Folder approvals take priority. Only messages handed to Windows count as a run.
                    bool answer=(string)m["moment"]=="done";
                    if(prompts.Count==0 && Info(answer ? T("Der Agent hat geantwortet.","The agent has answered.")
                        : T("Der Agent wartet auf dein Ja.","The agent is waiting for your yes."),null,HookDialog.ToolName((string)m["tool"]),answer))
                        Send(new {action="noticed",tool=m["tool"],moment=m["moment"]});
                    break;
                case "mcpEnd": if(setup!=null && setup.Id==(string)m["id"]) EndSetup();break;
                case "ask": Ask(m);break;
                case "cancel":
                    var prompt=prompts.FirstOrDefault(p=>p.Request==(string)m["request"]);
                    if(prompt!=null) prompt.Cancel();
                    break;
                case "agents":
                    agents.Read((System.Collections.IEnumerable)m["items"]);
                    menu.SetAgents(agents.Items);
                    if(agentsWindow!=null) agentsWindow.Render();
                    foreach(var open in Dialogs()) open.AgentsChanged();
                    break;
                case "folders":
                    FolderWindow().Set((System.Collections.IEnumerable)m["items"]);
                    menu.SetFolders(folders.Items.Count);
                    object known;
                    if(m.TryGetValue("claudeAvailable",out known)) claudeKnown=(bool)known;
                    if(change!=null && !change.Saving && folders.Items.All(i=>(string)i["id"]!=change.Id)) change.Cancel();
                    break;
                case "folderSaved":
                    var saved=Waiting(m);
                    if(saved!=null && !saved.Saved((bool)m["activate"])) Info(T("In Pinbase einmal „Aktivieren“ wählen. Danach kann es losgehen.",
                        "Choose “Enable” once in Pinbase. After that, work can start."));
                    break;
                case "folderError": NotSaved(m,T("Der gewählte Ordner stimmt nicht überein.","Folder mismatch."));break;
                case "saveError": NotSaved(m,T("Änderung nicht gespeichert. Prüfe die lokalen Rechte.",
                    "Change not saved. Check local permissions."));break;
            }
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

        // state: null leaves the open window as it is
        void ShowWelcome(string state) {
            if(state!=null) lastWelcome=state;
            quiet=reconnect=false;held=null;
            bool first=pairing==null;
            if(first) pairing=new ConnectDialog(T,ProductIcon,()=>Send(new {action="connect"}),EndWelcome,
                chats==null ? null : (Action)(()=>{chats.Use();OpenChats();pairing.Dispose();EndWelcome();}));
            if(state!=null) pairing.Update(state);
            if(first) pairing.Open(); else pairing.Activate();
        }
        string lastWelcome;
        void EndWelcome() {
            pairing=null;
            if(menu.Online) return;
            if(Chatting) Hold(lastWelcome=="waiting" ? "welcome" : lastWelcome); else Stop();
        }

        static void OpenComputers() { Process.Start("https://pinbase.app/app/agents/systems/computers"); }
        void CheckAgents() { Send(new {action="agentsCheck",path=Agents.SearchPath()}); }
        AgentsDialog AgentWindow() {
            return agentsWindow??(agentsWindow=new AgentsDialog(T,ProductIcon,agents,CheckAgents,OpenComputers,SyncPrompts,
                (step,allow)=>Send(new {action="claudeSetup",step,allow}),()=>File.Exists(Path.Combine(Root,"claude-code","setup.json"))));
        }
        FoldersDialog FolderWindow() {
            return folders??(folders=new FoldersDialog(T,ProductIcon,ChangeFolder,OpenComputers,SyncPrompts));
        }
        IEnumerable<FolderDialog> Dialogs() { return change==null ? prompts.ToArray() : prompts.Concat(new[]{change}).ToArray(); }
        // The dialog whose answer the worker is talking about
        FolderDialog Waiting(Dictionary<string,object> m) {
            object id;
            return m.TryGetValue("id",out id) ? Dialogs().FirstOrDefault(d=>d.Saving && d.Id==id as string) : null;
        }
        void NotSaved(Dictionary<string,object> m,string text) {
            var dialog=Waiting(m);
            if(dialog==null || !dialog.Failed(text)) Info(text);
        }
        void CloseFolders() {
            foreach(var dialog in Dialogs()) dialog.Dispose();
            prompts.Clear();change=null;
            if(folders!=null) folders.Dispose();
            if(agentsWindow!=null) agentsWindow.Dispose();
            folders=null;agentsWindow=null;
        }
        static string PickFolder(System.Windows.Window owner,string wanted) {
            var handle=new NativeWindow();
            handle.AssignHandle(new System.Windows.Interop.WindowInteropHelper(owner).Handle);
            try {
                using(var dialog=new FolderBrowserDialog {Description=wanted,ShowNewFolderButton=false})
                    return dialog.ShowDialog(handle)==DialogResult.OK ? dialog.SelectedPath : null;
            } finally { handle.ReleaseHandle(); }
        }
        void ChangeFolder(Dictionary<string,object> item) {
            if(change!=null) {
                if(change.Saving) return;
                change.Dispose();
            }
            change=new FolderDialog(T,ProductIcon,agents,item,ClaudeAvailable,Send,PickFolder,OpenComputers,SyncPrompts);
            change.Open(tray.Visible);
        }
        // Manual access is independent of permission to open a dialog automatically.
        void SyncPrompts() {
            if(stopping) return;
            if(change!=null && change.Over) {change.Dispose();change=null;}
            foreach(var prompt in prompts.ToArray()) {
                var each=prompt;
                if(notifications.Quiet)each.AutoOpen=false;
                if(each.Waiting && each.RemoveRow==null) each.RemoveRow=menu.AddApproval(each.Name,each.Folder,()=>OpenApproval(each.Request));
                if(!each.Waiting && each.RemoveRow!=null) {each.RemoveRow();each.RemoveRow=null;}
                if(each.Over) {prompts.Remove(each);each.Dispose();}
            }
            if(prompts.Any(p=>p.Shown)) return;
            var next=prompts.FirstOrDefault(p=>p.Waiting && p.AutoOpen);
            if(next!=null) next.Open(tray.Visible);
            else if(greet && prompts.Count==0) {greet=false;AgentWindow().Open(tray.Visible,true);}
        }
        void OpenApproval(string request) {
            if(stopping) return;
            var wanted=prompts.FirstOrDefault(p=>p.Request==request && p.Waiting);
            if(wanted==null) {
                Info(T("Diese Anfrage ist nicht mehr offen. Bei Bedarf in Pinbase erneut „Aktivieren“ wählen.",
                       "This request is no longer pending. Choose “Enable” in Pinbase to request it again if needed."));
                return;
            }
            foreach(var other in prompts) if(other!=wanted) other.Put();
            wanted.Open(tray.Visible);
        }
        void Ask(Dictionary<string,object> m) {
            string request=(string)m["request"];
            if(Convert.ToInt64(m["expires"])<=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() || prompts.Any(p=>p.Request==request)) return;
            object known;
            claudeKnown=m.TryGetValue("claudeAvailable",out known) && (bool)known;
            prompts.Add(new FolderDialog(T,ProductIcon,agents,m,ClaudeAvailable,Send,PickFolder,OpenComputers,SyncPrompts));
            SyncPrompts();
            // An agent can have come or gone since the last look.
            CheckAgents();
            Info(T("Klicke hier, um die Ordnerfreigabe zu öffnen. Prüfe den Pfad und bestätige ihn im Fenster.",
                   "Click to open the folder approval. Check the path and confirm it in the window."),request);
        }
    }
}
