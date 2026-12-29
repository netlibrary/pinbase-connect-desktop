using System;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Forms.Integration;
using Forms = System.Windows.Forms;

namespace Pinbase {
    sealed class TrayMenu : IDisposable {
        readonly Window window;
        readonly Func<string,string,string> T;
        readonly ContextMenu grants = new ContextMenu();
        readonly Action<string> request;
        bool online;
        System.Drawing.Point anchor;
        public bool Online { get { return online; } }
        public bool Visible { get { return window.IsVisible; } }
        public int GrantCount { get { return grants.Items.Count; } }

        public TrayMenu(Func<string,string,string> translate, Action<string> send, Action connect, Action quit, Action update, Action autostart) {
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
            Bind("Connect",T("Rechner verwalten","Manage computers"),delegate { window.Hide(); connect(); });
            Bind("Mcp","",delegate {window.Hide(); if(openSetup!=null)openSetup();});
            Bind("Folders",T("Lokale Freigaben","Local approvals"),delegate {
                grants.PlacementTarget = Get<Button>("Folders");
                grants.Placement = System.Windows.Controls.Primitives.PlacementMode.Right;
                grants.IsOpen = true;
            });
            Bind("Hooks","",delegate {window.Hide(); if(openHooks!=null)openHooks();});
            Bind("Autostart","",autostart);
            SetAutostart(false);
            Bind("OpenAdmin",T("Pinbase Admin öffnen","Open Pinbase Admin"),StartAdmin);
            Bind("Retry",T("Erneut versuchen","Try again"),StartAdmin);
            Bind("Disconnect","",delegate { request("adminClose"); });
            Bind("Quit",T("Beenden","Quit"),delegate { window.Hide(); quit(); });
            window.PreviewKeyDown += (_,e) => {
                if (e.Key == Key.Escape) { window.Hide(); e.Handled = true; }
                if (e.Key == Key.Up || e.Key == Key.Down) {
                    var current = Keyboard.FocusedElement as UIElement ?? window;
                    current.MoveFocus(new TraversalRequest(e.Key==Key.Up ? FocusNavigationDirection.Previous : FocusNavigationDirection.Next));
                    e.Handled = true;
                }
            };
            window.Deactivated += (_,e) => { if (!grants.IsOpen) window.Hide(); };
            window.Closing += (_,e) => { if (!disposing) { e.Cancel = true; window.Hide(); } };
            window.SizeChanged += (_,e) => Position();
            SetStatus(false, T("Verbindung wird geprüft …","Checking connection…"));
            SetAdmin("hidden",null);
            SetGrants(new System.Collections.ArrayList(),delegate {});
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
        public void SetGrants(System.Collections.IEnumerable entries, Action<string,string> revoke) {
            grants.Items.Clear();
            foreach (System.Collections.Generic.Dictionary<string,object> entry in entries) {
                string id = (string)entry["id"], folder = (string)entry["folder"];
                var item = new MenuItem {Header = new TextBlock {Text = folder, MaxWidth=520, TextTrimming=TextTrimming.CharacterEllipsis}, ToolTip=folder};
                item.Click += (_,e) => { window.Hide(); revoke(id,folder); };
                grants.Items.Add(item);
            }
            if (grants.Items.Count==0)
                grants.Items.Add(new MenuItem {Header=T("Keine Freigaben","No approvals"), IsEnabled=false});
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
            Get<Button>("Hooks").Content=shown==null ? T("Aufbewahrte Hooks","Kept hooks") : shown==true ? T("Hooks anzeigen: an","Show hooks: on") : T("Hooks anzeigen: aus","Show hooks: off");
        }
        // null: Windows does not tell, for example because of a policy.
        public void SetAutostart(bool? on) {
            ShowPart("Autostart",on!=null);
            Get<Button>("Autostart").Content=on==true ? T("Mit Windows starten: an","Start with Windows: on") : T("Mit Windows starten: aus","Start with Windows: off");
        }
        public void Hide() { window.Hide(); }
        public void SetUpdate(string version, string state) {
            ShowPart("UpdateGroup",version!=null);
            Get<Button>("Quit").IsEnabled=state!="waiting";
            if(version==null) return;
            bool failed=state=="failed", loading=state=="loading", waiting=state=="waiting";
            var hint=Get<TextBlock>("UpdateHint");
            hint.Foreground=ColorOf(failed ? "#973812" : "#42516D");
            hint.Text=failed ? T("Update fehlgeschlagen. Die bisherige Version läuft weiter.",
                                 "Update failed. The current version is still running.") :
                waiting ? T("Neustart, sobald laufende Aufträge fertig sind.","Restarting when active tasks finish.") :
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
            grants.IsOpen = false;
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
            string off=(string)Get<Button>("Autostart").Content;
            SetAutostart(true);
            if((string)Get<Button>("Autostart").Content==off) return false;
            SetAutostart(false);
            return !Shown("AdminGroup") && !Visible;
        }
        bool Shown(string name) { return Get<FrameworkElement>(name).Visibility==Visibility.Visible; }
    }
}
