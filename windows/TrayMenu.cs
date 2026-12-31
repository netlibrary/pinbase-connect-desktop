using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Forms.Integration;
using Forms = System.Windows.Forms;

namespace Pinbase {
    sealed partial class TrayMenu : IDisposable {
        readonly Window window;
        readonly Func<string,string,string> T;
        readonly Action<string> request;
        bool online;
        System.Drawing.Point anchor;
        public bool Online { get { return online; } }
        public bool Visible { get { return window.IsVisible; } }

        public TrayMenu(Func<string,string,string> translate, Action<string> send, Action chats, Action agents, Action folders, Action connect, Action quit, Action update, Action autostart) {
            T = translate;
            request = send;
            var assembly = Assembly.GetExecutingAssembly();
            using (var stream = assembly.GetManifestResourceStream("TrayMenu.xaml"))
                window = (Window)XamlReader.Load(stream);
            using (var stream = assembly.GetManifestResourceStream("wordmark.png")) {
                var image = new BitmapImage();
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
                image.Freeze();
                Get<Image>("Logo").Source = image;
            }
            Get<TextBlock>("Machine").Text = Environment.MachineName;
            Get<TextBlock>("Machine").ToolTip = Environment.MachineName;
            Get<TextBlock>("Version").Text = "v"+ConnectorUpdate.Installed.ToString(3);
            Bind("Update","",update);
            Get<TextBlock>("Checking").Text = T("Admin-Verbindung wird geprüft …","Checking Admin connection…");
            Get<TextBlock>("Connected").Text = T("Admin-Verbindung steht","Admin connected");
            Get<TextBlock>("ErrorTitle").Text = T("Pinbase Admin nicht erreichbar","Pinbase Admin unavailable");
            Bind("Chats","",delegate { window.Hide(); chats(); });
            SetChats(0);
            Bind("Reconnect","",delegate { if(connects!=null)connects(); });
            Bind("Codex","",delegate { window.Hide(); agents(); });
            Bind("Claude","",delegate { window.Hide(); agents(); });
            Bind("Connect",T("Rechner in Pinbase öffnen","Open computers in Pinbase"),delegate { window.Hide(); connect(); });
            Bind("Mcp","",delegate {window.Hide(); if(openSetup!=null)openSetup();});
            Bind("Folders","",delegate { window.Hide(); folders(); });
            Bind("Hooks","",delegate {window.Hide(); if(openHooks!=null)openHooks();});
            Bind("Autostart",T("Mit Windows starten","Start with Windows"),autostart);
            SetAutostart(false);
            Bind("OpenAdmin",T("Pinbase Admin öffnen","Open Pinbase Admin"),StartAdmin);
            Bind("Retry",T("Erneut versuchen","Try again"),StartAdmin);
            Bind("Disconnect","",delegate { request("adminClose"); });
            Bind("Quit",T("Beenden","Quit"),delegate { window.Hide(); quit(); });
            window.PreviewKeyDown += (_,e) => {
                if (Shown("NotificationMenu") && (e.Key==Key.Escape || e.Key==Key.Left || e.Key==Key.Back)) {
                    ShowNotifications(false); e.Handled=true;
                } else if (e.Key == Key.Escape) { window.Hide(); e.Handled = true; }
                if (e.Key == Key.Up || e.Key == Key.Down) {
                    var current = Keyboard.FocusedElement as UIElement ?? window;
                    current.MoveFocus(new TraversalRequest(e.Key==Key.Up ? FocusNavigationDirection.Previous : FocusNavigationDirection.Next));
                    e.Handled = true;
                }
            };
            window.Deactivated += (_,e) => window.Hide();
            window.Closing += (_,e) => { if (!disposing) { e.Cancel = true; window.Hide(); } };
            window.SizeChanged += (_,e) => Position();
            SetStatus(false, T("Verbindung wird geprüft …","Checking connection…"));
            SetAdmin("hidden",null);
            SetAgents(new Agent[0]);
            ShowPart("Folders",false);
        }
        TElement Get<TElement>(string name) where TElement : FrameworkElement {
            return (TElement)window.FindName(name);
        }
        void Bind(string name, string label, Action click) {
            var button = Get<Button>(name);
            button.Content = label;
            button.Click += (_,e) => click();
        }
        void StartAdmin() {
            SetAdmin("checking",null);
            request("adminOpen");
        }
        public Action AddApproval(string project, string folder, Action open) {
            return AddRow(T("Ordnerfreigabe öffnen","Open folder approval"),project,project+"\n"+folder,
                "M3,7Q3,5 5,5H10L12,7H19Q21,7 21,9V18Q21,20 19,20H5Q3,20 3,18Z M9,13L11,15 15,11",open);
        }
        public Action AddHook(string name, Action open) {
            return AddRow(T("Hook bestätigen","Confirm hook"),name,name,"M13,2L4,14H11L10,22 20,10H13Z",open);
        }
        // A row stays until the returned action takes it away.
        Action AddRow(string label, string name, string tip, string glyph, Action open) {
            var list = Get<StackPanel>("Approvals").Children;
            var button = new Button {
                Tag=glyph,
                Background=ColorOf("#EAF0FF"), Foreground=ColorOf("#2456DC"),
                ToolTip=tip,
                Content=new TextBlock {Text=label+" · "+name, TextTrimming=TextTrimming.CharacterEllipsis}
            };
            button.Click += (_,e) => { window.Hide(); open(); };
            list.Insert(0,button);
            return () => list.Remove(button);
        }
        // A label with something at the end of the row. A row says it as one name.
        void Fill(string name, string label, FrameworkElement end, string says) {
            var row=new DockPanel();
            if(end!=null) {
                end.Margin=new Thickness(10,0,10,0);
                DockPanel.SetDock(end,Dock.Right);
                row.Children.Add(end);
            }
            row.Children.Add(new TextBlock {Text=label, TextTrimming=TextTrimming.CharacterEllipsis});
            var button=Get<Button>(name);
            button.Content=row;
            AutomationProperties.SetName(button,says==null ? label : label+": "+says);
        }
        public void SetAgents(IEnumerable<Agent> agents) {
            ShowPart("Codex",false);
            ShowPart("Claude",false);
            ShowPart("AgentGroup",agents.Any());
            foreach(var agent in agents) {
                string name=agent.Tool=="codex" ? "Codex" : "Claude";
                bool warns=agent.State=="login" || agent.State=="old";
                string says=agent.Ready ? T("Bereit","Ready") : agent.State=="login" ? T("Nicht angemeldet","Not signed in") : agent.State=="old" ? T("Version zu alt","Version too old") :
                    agent.State=="missing" ? T("Nicht gefunden","Not found") : agent.State=="failed" ? T("Nicht geprüft","Not checked") : T("Wird geprüft …","Checking…");
                Fill(name,agent.Name,agent.Ready || warns ? (FrameworkElement)Ui.Status(agent.Ready ? Ui.Done : Ui.Warning,says,agent.Ready ? Ui.Green : Ui.Amber) : HooksDialog.Text(says,13,"#54637B"),says);
                ShowPart(name,true);
            }
        }
        // Without a connection nobody knows the folders yet.
        public void SetFolders(int count) {
            ShowPart("Folders",true);
            Fill("Folders",T("Ordner","Folders"),count>0 ? HooksDialog.Text(count.ToString(),13,"#54637B") : null,count>0 ? count.ToString() : null);
        }
        // waiting: how many chats need an answer
        public void SetChats(int waiting) {
            Get<Button>("Chats").Content=waiting==0 ? T("Chats öffnen","Open chats") : waiting==1 ? T("Chats öffnen, 1 wartet auf dich","Open chats, 1 is waiting for you") :
                string.Format(T("Chats öffnen, {0} warten auf dich","Open chats, {0} are waiting for you"),waiting);
        }
        Action connects;
        // A row that leads to a connection as long as there is none
        public void SetConnect(string label, Action open) {
            connects=open;
            Get<Button>("Reconnect").Content=label;
            ShowPart("Reconnect",open!=null);
        }
        public void Disconnected(Action restart) {
            SetStatus(false,T("Getrennt","Disconnected"));
            SetAdmin("hidden",null);
            SetAgents(new Agent[0]);
            SetHooks(null,null);
            Get<StackPanel>("Approvals").Children.Clear();
            ShowPart("Folders",false);
            SetConnect(T("Erneut verbinden","Reconnect"),restart);
        }
        // Quitting waits for running tasks. Nothing can be changed in the meantime.
        public void Finish() {
            if(Shown("NotificationMenu"))ShowNotifications(false);
            foreach(string name in new[]{"Chats","Reconnect","Codex","Claude","Folders","Hooks","Notifications","Mcp","Quit"}) Get<Button>(name).IsEnabled=false;
            // An update that is not ready yet no longer comes.
            if(!restarts) ShowPart("UpdateGroup",false);
        }
        string finishing;
        // The app comes back with an update once nothing runs any more.
        bool restarts;
        // What the worker still waits for: the agent and the title of its folder
        public void SetFinishing(System.Collections.IEnumerable items) {
            var names=items.Cast<Dictionary<string,object>>().Select(item=>{
                object title;
                string tool=HookDialog.ToolName((string)item["tool"]);
                return item.TryGetValue("title",out title) && !string.IsNullOrEmpty(title as string) ? string.Format(T("{0} in „{1}“","{0} in “{1}”"),tool,title) : tool;
            }).Distinct().ToList();
            finishing=names.Count==0 ? null : Agents.And(T,names)+(names.Count==1 ? T(" fertig ist"," finishes") : T(" fertig sind"," finish"));
            if(restarts) SetUpdate("","waiting");
            ShowPart("Finishing",finishing!=null && !restarts);
            Get<TextBlock>("Finishing").Text=string.Format(T("Wird beendet, sobald {0}.","Quits when {0}."),finishing);
        }
        static Brush ColorOf(string hex) { return (Brush)new BrushConverter().ConvertFromString(hex); }
        public void SetStatus(bool connected, string text) {
            online = connected;
            var status = Get<TextBlock>("Status");
            status.Text = text;
            status.Foreground = ColorOf(connected ? "#146C37" : "#54637B");
            Get<System.Windows.Shapes.Ellipse>("Dot").Fill = ColorOf(connected ? "#1B9358" : "#8894AE");
        }
        void ShowPart(string name, bool enabled) {
            Get<FrameworkElement>(name).Visibility = enabled ? Visibility.Visible : Visibility.Collapsed;
        }
        Action openSetup;
        public void SetMcp(string label,string context,Action open) {
            openSetup=open;
            ShowPart("Mcp",open!=null);
            if(open==null)return;
            var rows=new StackPanel();
            rows.Children.Add(new TextBlock{Text=label,TextTrimming=TextTrimming.CharacterEllipsis});
            rows.Children.Add(new TextBlock{Text=context,FontSize=12,FontWeight=FontWeights.Normal,Foreground=ColorOf("#42516D"),TextTrimming=TextTrimming.CharacterEllipsis});
            Get<Button>("Mcp").Content=rows;
        }
        Action openHooks;
        // shown: whether Pinbase sees the hooks. Without a connection there is only the window with the kept ones, if any.
        public void SetHooks(bool? shown,Action open) {
            openHooks=open;
            ShowPart("Hooks",open!=null);
            Get<Button>("Hooks").Content=shown==null ? T("Aufbewahrte Hooks","Kept hooks") : "Hooks";
        }
        // null: Windows does not tell, for example because of a policy.
        public void SetAutostart(bool? on) {
            ShowPart("Autostart",on!=null);
            var row=Get<Button>("Autostart");
            row.CommandParameter=on==true ? "M5,12.5L10,17.5 19.500,7" : null;
            AutomationProperties.SetName(row,on==true ? T("Mit Windows starten: an","Start with Windows: on") : T("Mit Windows starten: aus","Start with Windows: off"));
        }
        public void Hide() { window.Hide(); }
        public void SetUpdate(string version, string state) {
            ShowPart("UpdateGroup",version!=null);
            restarts=state=="waiting";
            Get<Button>("Quit").IsEnabled=!restarts;
            if(version==null) return;
            bool failed=state=="failed", loading=state=="loading", waiting=state=="waiting";
            var hint=Get<TextBlock>("UpdateHint");
            hint.Foreground=ColorOf(failed ? "#973812" : "#42516D");
            hint.Text=failed ? T("Update fehlgeschlagen. Die bisherige Version läuft weiter.",
                                 "Update failed. The current version is still running.") :
                waiting ? (finishing==null ? T("Neustart, sobald laufende Aufträge fertig sind.","Restarting when active tasks finish.") :
                    string.Format(T("Neustart, sobald {0}.","Restarting when {0}."),finishing)) :
                string.Format(T("Version {0} ist verfügbar.","Version {0} is available."),version);
            var button=Get<Button>("Update");
            button.IsEnabled=!loading && !waiting;
            button.Content=loading ? T("Update wird geprüft …","Checking update…") :
                waiting ? T("Aufträge abschließen …","Finishing tasks…") :
                failed ? T("Erneut versuchen","Try again") : T("Jetzt aktualisieren","Update now");
        }
        public void SetAdmin(string state, string error) {
            bool open = state=="open", waiting = state=="checking";
            ShowPart("AdminGroup",open || waiting || state=="idle");
            ShowPart("OpenAdmin",string.IsNullOrEmpty(error) && (open || state=="idle"));
            ShowPart("Progress",waiting);
            ShowPart("Ready",open);
            ShowPart("Disconnect",open || waiting);
            ShowPart("Warning",!string.IsNullOrEmpty(error));
            Get<TextBlock>("ErrorText").Text = error ?? "";
            var button = Get<Button>("OpenAdmin");
            button.Foreground = ColorOf(open ? "#101E41" : "#2456DC");
            button.Background = open ? Brushes.Transparent : ColorOf("#EAF0FF");
            Get<Button>("Disconnect").Content = waiting ? T("Abbrechen","Cancel") : T("Admin-Verbindung trennen","Disconnect Admin");
        }
        void Position() {
            var source = PresentationSource.FromVisual(window);
            if (source==null) return;
            var area = Forms.Screen.FromPoint(anchor).WorkingArea;
            var toDip = source.CompositionTarget.TransformFromDevice;
            Point min = toDip.Transform(new Point(area.Left,area.Top));
            Point max = toDip.Transform(new Point(area.Right,area.Bottom));
            Point cursor = toDip.Transform(new Point(anchor.X,anchor.Y));
            window.MaxHeight = max.Y-min.Y;
            window.Left = Math.Max(min.X,Math.Min(max.X-window.Width,cursor.X-window.Width/2));
            window.Top = cursor.Y < (min.Y+max.Y)/2 ? min.Y : max.Y-window.ActualHeight;
        }
        bool initialized, disposing;
        public void Toggle() {
            if (Visible) { window.Hide(); return; }
            ShowNotifications(false);
            anchor = Forms.Cursor.Position;
            if (!initialized) {
                ElementHost.EnableModelessKeyboardInterop(window);
                new System.Windows.Interop.WindowInteropHelper(window).EnsureHandle();
                initialized = true;
            }
            window.UpdateLayout();
            Position();
            window.Show();
            window.Activate();
        }
        public void Dispose() {
            disposing = true;
            pauseTimer.Stop();
            window.Close();
        }
        public bool Check() {
            if(Shown("UpdateGroup") || !Get<TextBlock>("Version").Text.StartsWith("v")) return false;
            SetUpdate("2.0.0","available");
            if(!Shown("UpdateGroup") || !Get<Button>("Update").IsEnabled) return false;
            SetUpdate("2.0.0","loading");
            if(Get<Button>("Update").IsEnabled) return false;
            SetUpdate("2.0.0","failed");
            if(!Get<Button>("Update").IsEnabled) return false;
            SetUpdate("2.0.0","waiting");
            if(Get<Button>("Update").IsEnabled || Get<Button>("Quit").IsEnabled) return false;
            SetUpdate(null,null);
            string none=(string)Get<Button>("Chats").Content;
            SetChats(1);
            if(!Shown("Chats") || (string)Get<Button>("Chats").Content==none) return false;
            SetChats(0);
            if((string)Get<Button>("Chats").Content!=none || Shown("Reconnect")) return false;
            SetConnect("Test",delegate {});
            if(!Shown("Reconnect")) return false;
            SetConnect(null,null);
            SetAdmin("idle",null);
            if (!Shown("AdminGroup") || !Shown("OpenAdmin") || Shown("Warning")) return false;
            SetAdmin("checking",null);
            if (Shown("OpenAdmin") || !Shown("Progress") || !Shown("Disconnect")) return false;
            SetAdmin("open",null);
            if (!Shown("Ready") || !Shown("Disconnect")) return false;
            SetAdmin("idle","Test");
            if (!Shown("Warning") || Shown("OpenAdmin") || Shown("Disconnect")) return false;
            SetAdmin("hidden",null);
            if(Shown("Hooks")) return false;
            SetHooks(true,delegate {});
            if(!Shown("Hooks")) return false;
            SetHooks(null,null);
            if(Shown("Folders")) return false;
            SetAutostart(true);
            if(Get<Button>("Autostart").CommandParameter==null) return false;
            SetAutostart(false);
            if(Get<Button>("Autostart").CommandParameter!=null || Shown("AgentGroup")) return false;
            SetAgents(new[]{new Agent("claude","Claude Code",null,null,null,null)});
            if(!Shown("AgentGroup") || !Shown("Claude") || Shown("Codex")) return false;
            SetAgents(new Agent[0]);
            return !Shown("AdminGroup") && !Visible;
        }
        bool Shown(string name) { return Get<FrameworkElement>(name).Visibility==Visibility.Visible; }
    }
}
