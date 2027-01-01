using System;
using System.Drawing;
using System.Windows.Forms;
#if WEBVIEW
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
#endif

namespace Pinbase {
    // What the window shows. It talks to ChatHost in lines of text.
    interface IChatPage {
        event Action<string> Said;
        void Say(string text);
        void Zoom(double factor);
        void Focus();
        void Close();
    }
    static class ChatPage {
#if WEBVIEW
        static readonly string[] Files={"Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.WinForms.dll","WebView2Loader.dll"};
#endif
        // The page of the chats, or a note if this PC lacks what it needs.
        internal static IChatPage Create(ChatHost host,ChatFrame frame) {
#if WEBVIEW
            if(Problem()==Lack.Nothing) return new WebPage(host,frame);
#endif
            return Note(host,frame);
        }
        internal static IChatPage Note(ChatHost host,ChatFrame frame) { return new MissingPage(host,frame,Problem()); }
        internal static Lack Problem() {
#if WEBVIEW
            // A virus scanner can take away or block the files of WebView2 next to this program. Looking for them first
            // matters: .NET remembers a file it could not load and never tries again.
            if(!Files.All(name=>File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,name)))) return Lack.Program;
            try { return WebPage.Available() ? Lack.Nothing : Lack.Windows; }
            catch(Exception) { return Lack.Program; }
#else
            return Lack.Windows;
#endif
        }
    }
    // What the page needs and does not find: a part of Windows or of this program
    enum Lack { Nothing,Windows,Program }

    sealed class MissingPage:IChatPage {
        const string Download="https://developer.microsoft.com/microsoft-edge/webview2/";
        readonly ChatFrame frame;
        readonly TableLayoutPanel body=new Layer {Dock=DockStyle.Fill,ColumnCount=1,RowCount=5};
        readonly Label text;
        readonly Button load,again;
        public event Action<string> Said { add {} remove {} }

        // The upper edge moves the window, as on the page of the chats.
        sealed class Layer:TableLayoutPanel {
            protected override void WndProc(ref Message m) {
                base.WndProc(ref m);
                if(m.Msg==0x84) m.Result=(IntPtr)(-1); // WM_NCHITTEST: nothing here, ask the window below
            }
        }
        // lack: Nothing if everything is there, but does not start right now
        internal MissingPage(ChatHost host,ChatFrame owner,Lack lack) {
            frame=owner;
            bool windows=lack==Lack.Windows;
            text=new Label {AutoSize=true,Anchor=AnchorStyles.None,TextAlign=ContentAlignment.MiddleCenter,
                Text=lack==Lack.Nothing ? host.T("Die Chats lassen sich gerade nicht öffnen.","The chats cannot be opened right now.") :
                    windows ? host.T("Für die Chats fehlt ein Teil von Windows.","The chats need a part of Windows that is missing.") :
                    host.T("Pinbase Desktop ist nicht vollständig. Installiere es neu.","Pinbase Desktop is incomplete. Install it again.")};
            load=ButtonOf(windows ? host.T("Bei Microsoft laden","Get it from Microsoft") : host.T("Herunterladen","Download"),
                ()=>host.Browse(windows ? Download : host.T("https://pinbase.app/downloads","https://pinbase.app/en/downloads")));
            load.Visible=lack!=Lack.Nothing;
            again=ButtonOf(load.Visible ? host.T("Erneut prüfen","Check again") : host.T("Erneut versuchen","Try again"),host.Reload);
            body.RowStyles.Add(new RowStyle(SizeType.Percent,50));
            for(int i=0;i<3;i++) body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            body.RowStyles.Add(new RowStyle(SizeType.Percent,50));
            body.Controls.Add(text,0,1);body.Controls.Add(load,0,2);body.Controls.Add(again,0,3);
            frame.Page.Controls.Add(body);
            frame.Themed+=Style;
            frame.Page.Resize+=Resized;
            Style();
        }
        static Button ButtonOf(string label,Action click) {
            var button=new Button {Text=label,AutoSize=true,Anchor=AnchorStyles.None,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
            button.Click+=(s,e)=>click();
            return button;
        }
        void Resized(object sender,EventArgs e) { Style(); }
        int height;
        void Style() {
            bool contrast=SystemInformation.HighContrast;
            var fill=contrast ? SystemColors.Highlight : frame.Dark ? Color.FromArgb(108,151,239) : Color.FromArgb(43,98,230);
            load.BackColor=fill;load.FlatAppearance.BorderColor=fill;
            load.ForeColor=contrast ? SystemColors.HighlightText : frame.Dark ? Color.FromArgb(12,23,49) : Color.White;
            again.ForeColor=contrast ? SystemColors.WindowText : frame.Dark ? Color.FromArgb(130,168,243) : Color.FromArgb(36,86,220);
            again.FlatAppearance.BorderColor=contrast ? SystemColors.WindowText : frame.Dark ? Color.FromArgb(60,72,101) : Color.FromArgb(198,207,234);
            int size=frame.Scaled(14);
            if(size==height) return;
            height=size;
            // In pixels, because this window scales on its own.
            text.Font=new Font("Segoe UI Semibold",frame.Scaled(20),GraphicsUnit.Pixel);
            text.Margin=new Padding(frame.Scaled(24),0,frame.Scaled(24),frame.Scaled(20));
            foreach(var button in new[]{load,again}) {
                button.Font=new Font("Segoe UI Semibold",size,GraphicsUnit.Pixel);
                button.Padding=new Padding(frame.Scaled(12),frame.Scaled(6),frame.Scaled(12),frame.Scaled(6));
                button.Margin=new Padding(0,0,0,frame.Scaled(10));
            }
        }
        public void Say(string line) {}
        public void Zoom(double factor) {}
        public void Focus() { (load.Visible ? load : again).Focus(); }
        public void Close() {
            frame.Themed-=Style;
            frame.Page.Resize-=Resized;
            body.Dispose();
        }
    }

#if WEBVIEW
    // The page from chat/ui in WebView2. Everything it loads comes from this program, nothing from the network.
    sealed class WebPage:IChatPage {
        const string Ui="chat/ui/";
        static readonly string[] Menu={"cut","copy","paste","selectAll"};
        static readonly Dictionary<string,object> site=ReadSite();
        readonly ChatHost host;
        readonly ChatFrame frame;
        readonly WebView2 view=new WebView2 {Dock=DockStyle.Fill,AllowExternalDrop=false};
        CoreWebView2 core;
        double zoom=1;
        bool closed;
        public event Action<string> Said;

        static Dictionary<string,object> ReadSite() {
            using(var reader=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream(Ui+"site.json"),Encoding.UTF8))
                return new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
        }
        static string Origin { get { return (string)site["origin"]; } }
        internal static bool Available() {
            GC.KeepAlive(typeof(WebView2));
            try { return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()); }
            catch(WebView2RuntimeNotFoundException) { return false; }
        }

        internal WebPage(ChatHost host,ChatFrame frame) {
            this.host=host;this.frame=frame;
            // WebView2 only works in a window that scales the same way as the one around it.
            ChatFrame.PerMonitor(()=>{
                var around=frame.Page.Handle;
                frame.Page.Controls.Add(view);
                return view.Handle;
            });
            frame.Themed+=Style;
            Style();
            Start();
        }
        // No white flash before the page is there
        void Style() { view.DefaultBackgroundColor=frame.BackColor; }
        async void Start() {
            try {
                // If WebView2 cannot create its folder itself, it says nothing and its process never ends.
                Directory.CreateDirectory(Path.Combine(host.WebData,"EBWebView"));
                // The window needs no network. Without these switches, a drawing could reach it through WebRTC, which no rule of the
                // page can forbid: The first ends UDP, the next two send everything else to a proxy that does not exist, and the last
                // one looks up no name. A name could carry what the drawing has read.
                var options=new CoreWebView2EnvironmentOptions("--webrtc-ip-handling-policy=disable_non_proxied_udp --proxy-server=127.0.0.1:9 --proxy-bypass-list=<-loopback> --host-resolver-rules=\"MAP * ~NOTFOUND\"");
                // What a crash leaves behind can hold parts of a chat. It does not go to Microsoft and does not stay.
                options.IsCustomCrashReportingEnabled=true;
                DropCrashes();
                var environment=await CoreWebView2Environment.CreateAsync(null,host.WebData,options);
                if(closed) return;
                await view.EnsureCoreWebView2Async(environment);
                if(closed) return;
                core=view.CoreWebView2;
                // In frames only, and before anything in them runs: A click there must not change the clipboard.
                await core.AddScriptToExecuteOnDocumentCreatedAsync("if(window!==top) Object.defineProperty(Document.prototype,'execCommand',{value:()=>false})");
                if(closed) return;
                Lock(environment);
                view.ZoomFactor=zoom;
                core.Navigate(Origin);
            } catch(Exception) {
                // For example a data folder that another process holds, or an update of WebView2 right now
                // or no WebView2 any more. This can happen before the window has taken over this page.
                host.Later(()=>{ if(!closed) host.Missing(); });
            }
        }
        void Lock(CoreWebView2Environment environment) {
            var settings=core.Settings;
            settings.AreDevToolsEnabled=false;
            settings.AreBrowserAcceleratorKeysEnabled=false;
            settings.AreDefaultScriptDialogsEnabled=false;
            settings.AreHostObjectsAllowed=false;
            settings.IsBuiltInErrorPageEnabled=false;
            settings.IsGeneralAutofillEnabled=false;
            settings.IsPasswordAutosaveEnabled=false;
            settings.IsPinchZoomEnabled=false;
            settings.IsStatusBarEnabled=false;
            settings.IsSwipeNavigationEnabled=false;
            settings.IsZoomControlEnabled=false;
            // The title bar of the page moves the window (app-region in style.css).
            settings.IsNonClientRegionSupportEnabled=true;

            core.NavigationStarting+=(s,e)=>{ if(!OfPage(e.Uri)) e.Cancel=true; };
            core.FrameNavigationStarting+=(s,e)=>{ if(DrawingOf(e.Uri)==null) e.Cancel=true; };
            core.NewWindowRequested+=(s,e)=>e.Handled=true;
            core.DownloadStarting+=(s,e)=>{ e.Cancel=true;e.Handled=true; };
            core.PermissionRequested+=(s,e)=>{ e.State=CoreWebView2PermissionState.Deny;e.Handled=true; };
            core.LaunchingExternalUriScheme+=(s,e)=>e.Cancel=true;
            core.BasicAuthenticationRequested+=(s,e)=>e.Cancel=true;
            core.ContextMenuRequested+=(s,e)=>{
                for(int i=e.MenuItems.Count-1;i>=0;i--) if(!Menu.Contains(e.MenuItems[i].Name)) e.MenuItems.RemoveAt(i);
                if(e.MenuItems.Count==0) e.Handled=true;
            };
            core.WebMessageReceived+=(s,e)=>{
                if(!OfPage(e.Source)) return;
                string text;
                try { text=e.TryGetWebMessageAsString(); } catch(ArgumentException) { return; }
                // Not in here: The page would hear and say nothing while a dialog of Windows is open.
                if(text!=null) host.Later(()=>{ if(!closed && Said!=null) Said(text); });
            };
            core.ProcessFailed+=(s,e)=>{
                // The page asks for everything again with "hello" and hears which drawings are gone. Any other process
                // is replaced by WebView2 itself.
                switch(e.ProcessFailedKind) {
                    case CoreWebView2ProcessFailedKind.RenderProcessUnresponsive: Ask();break;
                    case CoreWebView2ProcessFailedKind.BrowserProcessExited:
                    case CoreWebView2ProcessFailedKind.RenderProcessExited: Crashed();break;
                    case CoreWebView2ProcessFailedKind.FrameRenderProcessExited:
                        var origins=e.FrameInfosForFailedProcess.Select(f=>f.Source).Where(uri=>DrawingOf(uri)!=null).Select(uri=>new Uri(uri).GetLeftPart(UriPartial.Authority)+"/").Distinct().ToArray();
                        if(origins.Length>0) Say(new JavaScriptSerializer().Serialize(new {on="broken",urls=origins}));
                        break;
                }
            };
            core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All,CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested+=(s,e)=>Answer(environment,e);
        }
        // One crash can be told more than once.
        void Crashed() { host.Later(()=>{ if(!closed) host.Crashed(); }); }
        void DropCrashes() {
            try { foreach(string file in Directory.GetFiles(Path.Combine(host.WebData,"EBWebView","Crashpad","reports"))) File.Delete(file); }
            catch(IOException) {} catch(UnauthorizedAccessException) {} // none yet, or still being written
        }
        // The page has not taken a click or a key for about 16 seconds. If it is only slow, it answers within ten more.
        async void Ask() {
            var answer=core.ExecuteScriptAsync("1");
            for(int i=0;i<10;i++) {
                await Task.Delay(1000);
                if(closed || answer.IsCompleted) return;
            }
            Crashed();
        }
        static bool OfPage(string uri) { return uri!=null && uri.StartsWith(Origin,StringComparison.Ordinal); }
        // The path of a file for a drawing, null for any other address. Uri takes no more than 65519 characters.
        static string DrawingOf(string uri) {
            Uri parsed;
            return Uri.TryCreate(uri,UriKind.Absolute,out parsed) && parsed.Scheme=="https" && parsed.IsDefaultPort &&
                parsed.Host.EndsWith(".pinbase-drawing.example",StringComparison.Ordinal) ? parsed.AbsolutePath : null;
        }

        void Answer(CoreWebView2Environment environment,CoreWebView2WebResourceRequestedEventArgs e) {
            Func<Stream,int,string,CoreWebView2WebResourceResponse> make=(body,status,headers)=>
                environment.CreateWebResourceResponse(body,status,status==200 ? "OK" : "Not Found",headers);
            string uri=e.Request.Uri;
            // These carry their content with them.
            if(uri.StartsWith("data:",StringComparison.Ordinal) || uri.StartsWith("blob:",StringComparison.Ordinal)) return;
            string drawing=DrawingOf(uri);
            if(OfPage(uri)) {
                string file=uri.Substring(Origin.Length);
                if(file=="") file="index.html";
                object type;
                var stream=((Dictionary<string,object>)site["files"]).TryGetValue(file,out type) ? Assembly.GetExecutingAssembly().GetManifestResourceStream(Ui+file) : null;
                e.Response=stream==null ? make(null,404,"") :
                    make(stream,200,"Content-Type: "+type+"\r\nContent-Security-Policy: "+site["csp"]+"\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store");
            } else if(drawing!=null) {
                var wait=e.GetDeferral();
                host.Fetch(drawing,answer=>{
                    if(!closed) {
                        var body=answer==null ? null : answer["body"] as string;
                        if(body==null || (int)answer["status"]!=200) e.Response=make(null,404,"");
                        else {
                            var headers=new List<string> {"Content-Type: "+answer["type"]};
                            headers.AddRange(((Dictionary<string,object>)answer["headers"]).Select(h=>h.Key+": "+h.Value));
                            e.Response=make(new MemoryStream(Convert.FromBase64String(body)),200,string.Join("\r\n",headers));
                        }
                    }
                    wait.Complete();
                });
            } else e.Response=make(null,404,"");
        }

        public void Say(string text) { if(core!=null && !closed) core.PostWebMessageAsString(text); }
        public void Zoom(double factor) {
            zoom=factor;
            frame.Shrink(factor);
            if(core!=null) view.ZoomFactor=factor;
        }
        public void Focus() { view.Focus(); }
        public void Close() {
            closed=true;
            frame.Themed-=Style;
            view.Dispose();
            DropCrashes();
        }
    }
#endif
}
