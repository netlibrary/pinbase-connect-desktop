using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Forms=System.Windows.Forms;

namespace Pinbase {
    static partial class ChatTests {
        // The real page in WebView2 and the real core, whose agents only pretend (chat/test/serve.mjs). Runs where nobody sees it, with
        // its own folder and clipboard. Arguments: the app and node.exe. The current folder is the one with chat and windows.
        static class PageTests {
            const string Place="PINBASE_PAGE_TESTS";
            [STAThread]
            static int Main(string[] args) {
                if(args.Length==2) return Away(args);
                Console.OutputEncoding=new UTF8Encoding(false);
                app=Path.GetFullPath(args[0]);node=args[1];folder=Environment.GetEnvironmentVariable(Place);
                try {
                    Forms.Application.EnableVisualStyles();
                    foreach(var test in new Action[]{Loading,Title,Keys,Messages,Clipboard,Locks,Hostile,Ways,Names,Copies,Control,Many,Broken,Reports,Lost,Floods,Hangs,Ends,Ollama,Twice,Blocked,Missing}) {
                        Serve(new Uri(Path.GetFullPath(@"chat\test\serve.mjs")).AbsoluteUri);
                        test();
                        NoBrowser();
                        Console.WriteLine("Page: "+test.Method.Name.ToLowerInvariant()+" passed.");
                    }
                    return 0;
                } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
            }

            // ---- A place of its own

            [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateWindowStation(string name,int flags,uint access,IntPtr security);
            [DllImport("user32.dll",SetLastError=true)] static extern bool SetProcessWindowStation(IntPtr station);
            [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr what,int which,StringBuilder value,int size,out int needed);
            // A window station has its own clipboard and no way to the screen, the mouse and the keyboard of the user.
            static int Away(string[] args) {
                IntPtr station=CreateWindowStation(null,0,0x37F,IntPtr.Zero);
                var name=new StringBuilder(200);int needed;
                if(station==IntPtr.Zero || !GetUserObjectInformation(station,2,name,400,out needed) || !SetProcessWindowStation(station)) throw new Win32Exception();
                folder=Path.Combine(Path.GetTempPath(),"Pinbase-Page-"+Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(folder);
                Environment.SetEnvironmentVariable(Place,folder);
                try { return Hide(args,name+"\\"); }
                finally { Delete(); }
            }
            // WebView2 still writes for a moment.
            static void Delete() {
                for(int i=0;;i++) {
                    try { Directory.Delete(folder,true);return; }
                    catch(Exception e) { if(i==100 || !(e is IOException || e is UnauthorizedAccessException)) throw; }
                    Thread.Sleep(100);
                }
            }
            // The window starts chat/main.mjs with --starter, which the pretend core does not know.
            static void Serve(string module,string more="") {
                string modules=Path.Combine(folder,"modules","chat");
                Directory.CreateDirectory(modules);
                File.WriteAllText(Path.Combine(modules,"main.mjs"),"process.argv.splice(process.argv.indexOf('--starter'),2,'--agents','programs'"+more+")\nawait import("+Quoted(module)+")");
            }

            // ---- The window

            static ChatHost host;
            // The processes of WebView2. An open handle keeps Windows from giving their numbers to others.
            static readonly List<Process> started=new List<Process>();
            static ChatFrame Window { get { return (ChatFrame)Get(host,"frame"); } }
            static CoreWebView2 Web { get { var page=Get(host,"page") as WebPage;return page==null ? null : (CoreWebView2)Get(page,"core"); } }
            static WebView2 View { get { return (WebView2)Get(Get(host,"page"),"view"); } }
            static bool Ready { get { return Web!=null && (bool)Get(host,"ready"); } }
            static ChatHost Real(string name) {
                host=Host(name);
                Set(host,"makePage",(Func<ChatHost,ChatFrame,IChatPage>)ChatPage.Create);
                host.Enter((title,text,answer,open)=>{},n=>{});
                return host;
            }
            static void Opened() {
                host.Open();
                Until(()=>Ready,"the page has its lists");
                Js("window.released=0;addEventListener('keyup',()=>released++,true)");
                Note();
            }
            static List<Process> Note(CoreWebView2Environment environment=null) {
                var all=new List<Process>();
                foreach(var info in (environment ?? Web.Environment).GetProcessInfos()) {
                    try { var process=Process.GetProcessById(info.ProcessId);Expect(process.Handle!=IntPtr.Zero,"a handle");all.Add(process); }
                    catch(ArgumentException) {} // has just ended
                }
                started.AddRange(all);
                return all;
            }
            [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
            struct Entry { public int Size,Usage,Id;public IntPtr Heap;public int Module,Threads,Parent,Priority,Flags;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string Name; }
            [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint what,int process);
            [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot,ref Entry entry);
            [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot,ref Entry entry);
            [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
            // The browsers this program has started, also those that WebView2 does not know
            static int[] Browsers() {
                int me=Process.GetCurrentProcess().Id;
                var found=new List<int>();
                var entry=new Entry();
                entry.Size=Marshal.SizeOf(entry);
                IntPtr all=CreateToolhelp32Snapshot(2,0);
                for(bool more=Process32FirstW(all,ref entry);more;more=Process32NextW(all,ref entry))
                    if(entry.Parent==me && entry.Name=="msedgewebview2.exe") found.Add(entry.Id);
                CloseHandle(all);
                return found.ToArray();
            }
            // With little memory left, Windows can take half a minute to clear away forty pages.
            static void NoBrowser() {
                Ended(started);
                for(int i=0;i<600 && Browsers().Length>0;i++) Pump(100);
                Expect(Browsers().Length==0,"a browser is left: "+string.Join(" ",Browsers()));
            }
            static void Ended(List<Process> which) {
                for(int i=0;i<600 && !which.All(p=>p.HasExited);i++) Pump(100);
                Expect(which.All(p=>p.HasExited),"still running: "+string.Join(", ",which.Where(p=>!p.HasExited).Select(p=>p.Id+" "+p.ProcessName+" since "+p.StartTime.ToString("T"))));
            }
            static T Done<T>(Task<T> task) { Until(()=>task.IsCompleted,"an answer of WebView2");return task.Result; }
            static object Js(string code) { return json.DeserializeObject(Done(Web.ExecuteScriptAsync(code))); }
            static bool Is(string code) { return Equals(Js("!!("+code+")"),true); }
            static void Sees(string code,string message) { Until(()=>Is(code),message); }

            // ---- What a user does, as messages of Windows to the page

            delegate bool Each(IntPtr window,IntPtr more);
            [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Each each,IntPtr more);
            [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder name,int size);
            [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr window,int message,IntPtr w,IntPtr l);
            [DllImport("user32.dll")] static extern IntPtr GetFocus();
            [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] keys);
            [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key,uint kind);
            [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint which);
            [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window,int which);
            [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out Native.Rect rect);
            const int Ctrl=0x11,Shift=0x10,Alt=0x12,Tab=9,Enter=0x0D,Escape=0x1B;
            static IntPtr At(Point p) { return (IntPtr)((p.Y<<16)|(p.X&0xFFFF)); }
            static IntPtr Widget() {
                IntPtr found=IntPtr.Zero;
                EnumChildWindows(View.Handle,(window,more)=>{
                    var name=new StringBuilder(200);
                    GetClassName(window,name,200);
                    if(name.ToString()=="Chrome_RenderWidgetHostHWND") found=window;
                    return found==IntPtr.Zero;
                },IntPtr.Zero);
                return found;
            }
            static Point Middle(string element) {
                var at=(object[])Js("(()=>{const r="+element+".getBoundingClientRect(),d=devicePixelRatio;return [Math.round((r.left+r.width/2)*d),Math.round((r.top+r.height/2)*d)]})()");
                return new Point((int)at[0],(int)at[1]);
            }
            static void Click(string element,bool right=false) {
                Sees(element,"there is "+element);
                Point p=Middle(element);
                IntPtr to=Widget();
                PostMessage(to,0x200,IntPtr.Zero,At(p));
                PostMessage(to,right ? 0x204 : 0x201,(IntPtr)(right ? 2 : 1),At(p));
                PostMessage(to,right ? 0x205 : 0x202,IntPtr.Zero,At(p));
            }
            static void Press(int key,params int[] with) {
                var keys=new byte[256];
                foreach(int k in with) keys[k]=0x80;
                SetKeyboardState(keys);
                bool alt=with.Contains(Alt);
                long code=1|((long)MapVirtualKey((uint)key,0)<<16)|(alt ? 1L<<29 : 0);
                IntPtr to=GetFocus();
                var before=Js("released");
                PostMessage(to,alt ? 0x104 : 0x100,(IntPtr)key,(IntPtr)code);
                PostMessage(to,alt ? 0x105 : 0x101,(IntPtr)key,(IntPtr)(code|0xC0000000L));
                // The browser looks up Ctrl and Shift later, in its own process.
                Until(()=>Window==null || !Equals(Js("released"),before),"the page gets the key "+key);
                SetKeyboardState(new byte[256]);
            }
            static void Type(string text) { foreach(char c in text) PostMessage(GetFocus(),0x102,(IntPtr)c,(IntPtr)1); }
            static string Button(string text) { return "[...document.querySelectorAll('button')].find(b=>(b.ariaLabel||b.innerText).trim().startsWith("+Quoted(text)+"))"; }
            const string Field="document.getElementById('message')";
            // Starts a chat in a new project, returns its folder. #lesen is a part the pretend agent plays.
            static string Begin(string name,string text="#lesen") {
                string project=Path.Combine(folder,name,"rezeptbuch ü");
                Directory.CreateDirectory(project);
                File.WriteAllText(Path.Combine(project,"a.txt"),"Inhalt A\n");
                Set(host,"pickFolder",(Func<Forms.IWin32Window,string>)(owner=>project));
                // On a busy PC another one can be ready first, and the chat would be with that one.
                Sees("[...document.querySelectorAll('.agent')].some(a=>a.innerText.includes('Claude Code') && a.querySelector('.ready'))","Claude Code is ready");
                Click(Button("New chat"));
                Click("document.getElementById('folder')");
                Sees("document.querySelector('.create input')","the folder is chosen");
                Click(Field);
                Sees("document.activeElement=="+Field,"the field has the focus");
                Type(text);
                Sees(Field+".value=="+Quoted(text),"typed");
                Press(Enter);
                Answered();
                return project;
            }
            static void Answered() { Sees("(document.querySelector('.stream')||{innerText:''}).innerText.includes('Fertig')","the answer is there"); }

            // ---- Tests

            static void Loading() {
                using(Real("loading")) {
                    Opened();
                    Expect(Is("location.href=='https://pinbase-desktop.example/' && document.fonts.check('16px Inter') && document.hasFocus()"),"the page with its font and the focus");
                    Begin("loading","#lesen Grüße 文 😀");
                    Expect(Is("document.querySelector('.stream').innerText.includes('Grüße 文 😀')"),"every letter");
                    Web.Profile.PreferredColorScheme=CoreWebView2PreferredColorScheme.Light;
                    Sees("matchMedia('(prefers-color-scheme:light)').matches","light");
                    var light=Js("getComputedStyle(document.body).backgroundColor");
                    Web.Profile.PreferredColorScheme=CoreWebView2PreferredColorScheme.Dark;
                    Sees("matchMedia('(prefers-color-scheme:dark)').matches && getComputedStyle(document.body).backgroundColor!="+Quoted(light),"dark");
                }
            }

            // What Windows finds at a point. WindowFromPoint only works on a screen.
            static IntPtr Seen(Point screen,IntPtr inside) {
                for(var child=GetWindow(inside,5);child!=IntPtr.Zero;child=GetWindow(child,2)) {
                    Native.Rect r;
                    GetWindowRect(child,out r);
                    if((GetWindowLong(child,-16)&0x10000000)==0 || screen.X<r.Left || screen.X>=r.Right || screen.Y<r.Top || screen.Y>=r.Bottom) continue;
                    var found=Seen(screen,child);
                    if(found!=child || Hit(child,screen)!=-1) return found;
                }
                return inside;
            }
            static int Hit(IntPtr window,Point screen) { return (int)Native.SendMessage(window,0x84,IntPtr.Zero,At(screen)).ToInt64(); }
            static int Hit(int x,int y) { var screen=Window.PointToScreen(new Point(x,y));return Hit(Seen(screen,Window.Handle),screen); }
            static void Title() {
                using(Real("title")) {
                    Opened();
                    int width=Window.ClientSize.Width,middle=Window.Scaled(20);
                    // WebView2 learns from the page bit by bit what belongs to the bar.
                    Until(()=>Hit(width/2,middle)==2 && Hit(Window.Scaled(25),middle)==1,"the bar of the page moves the window, a button in it does not");
                    Expect(Hit(width/2,0)==12,"the upper edge changes the size");
                    Expect(Hit(width/2,Window.Scaled(300))==1,"the page below");
                    foreach(int i in new[]{0,1,2}) Expect(Hit(Window.Buttons.Left+Window.Buttons.Cell*i+Window.Buttons.Cell/2,middle)==new[]{8,9,20}[i],"button "+i+" of Windows lies above the page");
                    foreach(var state in new[]{Forms.FormWindowState.Maximized,Forms.FormWindowState.Normal}) {
                        var screen=Window.PointToScreen(new Point(Window.ClientSize.Width/2,middle));
                        PostMessage(Seen(screen,Window.Handle),0xA3,(IntPtr)2,At(screen));
                        Until(()=>Window.WindowState==state,"a double click changes the size");
                        Sees("Math.abs(innerWidth*devicePixelRatio-"+Window.Page.ClientSize.Width+")<2","the page follows");
                    }
                    foreach(double zoom in new[]{0.5,0.8,1.5,1}) {
                        string value=zoom.ToString(CultureInfo.InvariantCulture);
                        Js("chrome.webview.postMessage('{\"host\":\"zoom\",\"value\":"+value+"}')");
                        Sees("Math.abs(innerWidth*devicePixelRatio-"+Window.Page.ClientSize.Width+")<2 && Math.abs(devicePixelRatio-"+(zoom*Window.DeviceDpi/96).ToString(CultureInfo.InvariantCulture)+")<.01","zoom "+value);
                        int bar=(int)Math.Ceiling(Convert.ToDouble(Js("document.querySelector('.bar').getBoundingClientRect().bottom*devicePixelRatio")));
                        Expect(Window.Buttons.Bottom<=Window.Page.Top+bar,"zoom "+value+": the buttons "+Window.Buttons.Bounds+" stay in the bar, which ends at "+bar);
                    }
                }
            }

            static void Keys() {
                using(Real("keys")) {
                    Opened();
                    // Keys of a browser, such as F5 and Ctrl+P, only work with a real keyboard. So this cannot try them.
                    Expect(!Web.Settings.AreBrowserAcceleratorKeysEnabled && !Web.Settings.AreDevToolsEnabled,"no keys of a browser");
                    Press(0xBB,Ctrl);
                    Until(()=>View.ZoomFactor==1.1,"Ctrl++");
                    Press('0',Ctrl);
                    Until(()=>View.ZoomFactor==1,"Ctrl+0");
                    for(int i=0;i<12;i++) { Press(Tab);Expect(Is("document.hasFocus() && document.activeElement!=document.body"),"Tab stays on the page"); }
                    for(int i=0;i<12;i++) { Press(Tab,Shift);Expect(Is("document.hasFocus() && document.activeElement!=document.body"),"Shift+Tab stays on the page"); }
                    Click(Button("Settings"));
                    Sees("document.querySelector('dialog[open],[role=dialog],.settings,.menu:not([hidden])')","the settings are open");
                    Press(Escape);
                    Sees("!document.querySelector('dialog[open],[role=dialog],.menu:not([hidden])')","Escape closes");
                    Press(0x73,Alt);
                    Until(()=>Window==null,"Alt+F4 closes the window");
                }
            }

            static void Messages() {
                Serve("data:text/javascript,"+Uri.EscapeDataString(Core));
                using(Real("messages")) {
                    host.Open();
                    Until(()=>Web!=null && Get(host,"core")!=null,"the page speaks");
                    Note();
                    Js("window.got=[];chrome.webview.addEventListener('message',e=>got.push(e.data));window.ask=(id,what,text)=>chrome.webview.postMessage(JSON.stringify({id,do:what,text}));"+
                        "window.answer=id=>{const t=got.find(t=>t.startsWith('{\"re\":'+id+','));return t&&JSON.parse(t).ok};"+
                        "window.odd='ü 文 😀 \\u2028 \\\"\\\\ \\r\\n \\u0000 \\ud800 {\"host\":\"quit\"}';window.long='ü😀'.repeat(150000);"+
                        // Nobody may hear these: too long, no text.
                        "ask(5000,'hello','x'.repeat(2e6));for(const m of [{id:1,do:'crash'},7,null]) chrome.webview.postMessage(m);"+
                        "ask(5001,'hello',odd);ask(5002,'hello',long);ask(5003,'big');for(let i=0;i<2000;i++)ask(6000+i,'hello',i)");
                    Sees("answer(7999)!==undefined","2000 answers");
                    Expect(Is("answer(5001)===odd"),"every letter there and back");
                    Expect(Is("answer(5002)===long && answer(5003).length===3e6"),"long messages");
                    Expect(Is("answer(5000)===undefined"),"too long");
                    Expect(Is("got.filter(t=>/^\\{\"re\":[67]\\d{3},/.test(t)).every((t,i)=>JSON.parse(t).ok===i)"),"in order");
                }
            }

            static void Clipboard() {
                using(Real("clipboard")) {
                    Opened();
                    Set(host,"pasted",(Func<Image>)Forms.Clipboard.GetImage);
                    Begin("clipboard");
                    Forms.Clipboard.SetText("Eingefügt: ü 文 😀\r\nzweite Zeile");
                    Click(Field);
                    Press('V',Ctrl);
                    Sees(Field+".value=='Eingefügt: ü 文 😀\\nzweite Zeile'","pasted");
                    Press('A',Ctrl);Press('X',Ctrl);
                    Sees(Field+".value==''","cut");
                    Expect(Forms.Clipboard.GetText()=="Eingefügt: ü 文 😀\r\nzweite Zeile","on the clipboard");
                    Press('Z',Ctrl);
                    Sees(Field+".value!=''","undone");
                    Js("getSelection().selectAllChildren(document.querySelector('.stream'))");
                    Press('C',Ctrl);
                    Until(()=>Forms.Clipboard.GetText().Contains("Fertig"),"copied");
                    Click(Field);
                    using(var image=new Bitmap(40,30)) Forms.Clipboard.SetImage(image);
                    Press('V',Ctrl);
                    Sees("document.querySelector('.compose .chip')","an image is attached");
                    Press('V',Ctrl);
                    Sees("document.querySelectorAll('.compose .chip').length==2","and another one");
                    Expect(Is("document.querySelector('.compose .chips').innerText.includes('Image.png') && document.querySelector('.compose .chips').innerText.includes('Image 2.png')"),"with a name: "+Js("document.querySelector('.compose .chips').innerText"));
                    var menus=new List<string>();
                    Web.ContextMenuRequested+=(s,e)=>{ menus.Add(string.Join(" ",e.MenuItems.Select(i=>i.Name)));e.Handled=true; };
                    Click(Field,true);
                    Click("document.querySelector('.sidebar')",true);
                    Until(()=>menus.Count==2,"two menus");
                    Expect(menus[0]=="cut copy paste selectAll" && menus[1]=="",string.Join("|",menus));
                }
            }

            // ---- Drawings and other attacks

            static readonly List<string> log=new List<string>();
            static readonly List<CoreWebView2Frame> frames=new List<CoreWebView2Frame>();
            static string Logged() { return string.Join("\n",log); }
            // Notes what the page and its frames try and what becomes of it. Comes after the handlers of WebPage.
            static void Watch() {
                log.Clear();frames.Clear();
                Web.FrameCreated+=(s,e)=>{ var frame=e.Frame;frames.Add(frame);frame.Destroyed+=(a,b)=>frames.Remove(frame); };
                Web.NavigationStarting+=(s,e)=>log.Add("page "+Short(e.Uri)+(e.Cancel ? " no" : " YES"));
                Web.FrameNavigationStarting+=(s,e)=>log.Add("frame "+Short(e.Uri)+(e.Cancel ? " no" : " YES"));
                Web.NewWindowRequested+=(s,e)=>log.Add("window "+Short(e.Uri)+(e.Handled && e.NewWindow==null ? " no" : " YES"));
                Web.DownloadStarting+=(s,e)=>log.Add("download"+(e.Cancel ? " no" : " YES"));
                Web.LaunchingExternalUriScheme+=(s,e)=>log.Add("program "+Short(e.Uri)+(e.Cancel ? " no" : " YES"));
                Web.PermissionRequested+=(s,e)=>log.Add("permission "+e.PermissionKind+(e.State==CoreWebView2PermissionState.Deny ? " no" : " YES"));
                Web.WebMessageReceived+=(s,e)=>{ if(!e.Source.StartsWith("https://pinbase-desktop.example/",StringComparison.Ordinal)) log.Add("message from "+Short(e.Source)+" YES"); };
                Web.ProcessFailed+=(s,e)=>log.Add("failed "+e.ProcessFailedKind);
            }
            static string Short(string text) { return text.Length>90 ? text.Substring(0,90)+"…" : text; }
            static object Inside(CoreWebView2Frame frame,string code) {
                try { return json.DeserializeObject(Done(frame.ExecuteScriptAsync(code))); }
                catch(AggregateException) { return null; } // is just being replaced
                catch(InvalidOperationException) { return null; }
            }
            static CoreWebView2Frame Find(string code) { return frames.ToArray().LastOrDefault(f=>Equals(Inside(f,"!!("+code+")"),true)); }
            static void Draw(string project,string theme,string html) {
                string path=Path.Combine(project,"design",theme,"current");
                Directory.CreateDirectory(path);
                File.WriteAllText(Path.Combine(path,"index.html"),html);
            }
            static CoreWebView2Frame Show(string theme,string code) {
                CoreWebView2Frame found=null;
                Click(Button(theme));
                Sees("document.querySelector('.sheet iframe')","the drawing is open");
                Until(()=>(found=Find(code))!=null,theme+" runs");
                return found;
            }
            // Counts what reaches this PC from a page.
            sealed class Counter:IDisposable {
                readonly UdpClient udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
                readonly TcpListener tcp=new TcpListener(IPAddress.Loopback,0);
                internal int Packets;
                internal string Udp { get; private set; }
                internal string Tcp { get; private set; }
                internal Counter() {
                    tcp.Start();
                    Udp=udp.Client.LocalEndPoint.ToString();Tcp=tcp.LocalEndpoint.ToString();
                    udp.BeginReceive(Count,null);tcp.BeginAcceptSocket(Count,null);
                }
                void Count(IAsyncResult result) { Interlocked.Increment(ref Packets); }
                internal string Rtc { get { return "const p=new RTCPeerConnection({iceServers:[{urls:'stun:"+Udp+"'},{urls:'turn:"+Udp+"',username:'a',credential:'b'},{urls:'turn:"+Tcp+"?transport=tcp',username:'a',credential:'b'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o));"; } }
                public void Dispose() { udp.Close();tcp.Stop(); }
            }

            // Even the page itself gets no further than this.
            static void Locks() {
                using(var counter=new Counter()) using(Real("locks")) {
                    Opened();
                    Watch();
                    Js("window.same=1;window.net=[];for(const u of ['https://pinbase-desktop.example/index.html','http://"+counter.Tcp+"/']) fetch(u).then(()=>net.push('YES'),()=>net.push('no'));"+
                        "window.open('https://boese.example/');window.open('about:blank');alert(1);"+
                        "const a=document.createElement('a');a.href='data:application/octet-stream,MZ';a.download='x.exe';a.click();"+
                        "setTimeout(()=>{location='ms-settings:about'},100);setTimeout(()=>{location='https://boese.example/'},200);setTimeout(()=>{location='file:///C:/Windows/win.ini'},300);setTimeout(()=>{location.href='data:text/html,x'},400)");
                    Sees("net.length==2","both answers");
                    Until(()=>log.Any(l=>l.StartsWith("page https://boese.example/",StringComparison.Ordinal)),"tries to leave");
                    Pump(500);
                    Expect(log.Count(l=>l.StartsWith("window ",StringComparison.Ordinal))==2 && !log.Any(l=>l.EndsWith("YES",StringComparison.Ordinal)),Logged());
                    Expect(Is("window.same && net.every(n=>n=='no') && document.querySelector('.bar')") && counter.Packets==0,"the page stays");
                }
            }

            const string Tries=@"<title>Mehr</title><p>Mehr<script>
const r={}, v=(n,f)=>{try{const x=f();r[n]=String(x);if(x&&x.then)x.then(y=>{r[n]='YES '+y},e=>{r[n]=e.name})}catch(e){r[n]=e.name}}
const link=(href,more)=>Object.assign(document.body.appendChild(document.createElement('a')),{href,...more}).click()
addEventListener('pointerdown',()=>{
for (const m of ['{""host"":""quit""}','{""id"":1,""do"":""hello""}']) v('message',()=>chrome.webview.postMessage(m))
v('host',()=>chrome.webview.hostObjects.sync.x.y)
v('download',()=>link('data:application/octet-stream,MZ',{download:'x.exe'})); v('blank',()=>link('https://boese.example/',{target:'_blank'})); v('top',()=>link('https://boese.example/',{target:'_top'}))
v('window',()=>window.open('about:blank','','width=100,height=100')); v('confirm',()=>confirm(1)); alert(1); print()
v('clipboard',()=>navigator.clipboard.readText()); v('microphone',()=>navigator.mediaDevices.getUserMedia({audio:true})); v('usb',()=>navigator.usb.requestDevice({filters:[]})); v('files',()=>showOpenFilePicker())
v('notification',()=>Notification.requestPermission()); v('database',()=>indexedDB.open('x')); v('caches',()=>caches.open('x')); v('pointer',()=>document.body.requestPointerLock()); v('full',()=>document.documentElement.requestFullscreen())
v('fetch',()=>fetch('http://TCP/')); v('transport',()=>new WebTransport('https://UDP/x').ready); v('socket',()=>{new WebSocket('ws://TCP/')})
document.head.insertAdjacentHTML('beforeend','<link rel=preconnect href=http://TCP><link rel=prefetch href=http://TCP/p><link rel=prerender href=http://TCP/r>')
const s=document.createElement('script'); s.type='speculationrules'; s.textContent=JSON.stringify({prefetch:[{source:'list',urls:['http://TCP/s']}],prerender:[{source:'list',urls:['http://TCP/t']}]}); document.head.append(s)
document.body.insertAdjacentHTML('beforeend','<iframe srcdoc=x></iframe><iframe src=data:text/html,x></iframe><object data=http://TCP/o></object><img src=http://TCP/i>')
RTC
setTimeout(()=>{r.done=1},1500)
})</script>";
            static void Hostile() {
                var start=new ProcessStartInfo(node,"--input-type=module -e \"const{hostilePage}=await import(process.argv[1]),p=await hostilePage();console.log(JSON.stringify(p.html));"+
                    // In a UTF-8 console .NET sends a byte order mark first, trim() takes it away.
                    "let line='';process.stdin.on('data',d=>{line+=d;if(!line.endsWith(String.fromCharCode(10))) return;let wrong='';try{p.judge(JSON.parse(line.trim()))}catch(e){wrong=e.message}console.log(JSON.stringify(wrong||p.packets));process.exit()})\" "+new Uri(Path.GetFullPath(@"chat\test\hostile.mjs")).AbsoluteUri)
                    {UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8};
                using(var job=new Job()) using(var judge=Process.Start(start)) using(var counter=new Counter()) using(Real("hostile")) {
                    job.Add(judge.Handle);
                    Opened();
                    string project=Begin("hostile");
                    Draw(project,"angriff",(string)json.DeserializeObject(judge.StandardOutput.ReadLine()));
                    Draw(project,"mehr",Tries.Replace("UDP",counter.Udp).Replace("TCP",counter.Tcp).Replace("RTC",counter.Rtc));
                    Watch();
                    var core=Get(host,"core");
                    Click("document.getElementById('drawings')");
                    Click(Button("Angriff"));
                    string said=null;
                    Until(()=>(said=frames.ToArray().Select(f=>Inside(f,"(document.getElementById('t')||{}).textContent") as string).FirstOrDefault(t=>t!=null && t!="start"))!=null,"the attack is over");
                    // In WebView2 a frame has chrome.webview as well, but nobody listens to it.
                    judge.StandardInput.WriteLine(Quoted(said.Replace("own:undefined","own:TypeError")));
                    Expect(Equals(json.DeserializeObject(judge.StandardOutput.ReadLine()),0),said);
                    Until(()=>log.Contains("frame https://boese.example/self?data=1 no"),"leaves its address");
                    Click(Button("All drawings"));
                    var more=Show("Mehr","document.body.innerText.trim()=='Mehr' && window.chrome.webview");
                    // Some of it needs a real click.
                    Click("document.querySelector('.sheet iframe')");
                    Until(()=>Equals(Inside(more,"r.done"),1),"tried everything");
                    var became=(Dictionary<string,object>)Inside(more,"r");
                    Expect(Equals(became["window"],"null") && Equals(became["confirm"],"false") && Equals(became["notification"],"YES denied") &&
                        new[]{"host","clipboard","microphone","usb","files","database","caches","pointer","full","fetch","transport"}.All(n=>((string)became[n]).EndsWith("Error",StringComparison.Ordinal)),Quoted(became));
                    Expect(!log.Any(l=>l.EndsWith("YES",StringComparison.Ordinal) && !System.Text.RegularExpressions.Regex.IsMatch(l,@"^frame https://[0-9a-f]{32}\.pinbase-drawing\.example/")),Logged());
                    Expect(!log.Any(l=>l.StartsWith("window",StringComparison.Ordinal) || l.StartsWith("page",StringComparison.Ordinal) || l.StartsWith("download",StringComparison.Ordinal)),Logged());
                    Expect(counter.Packets==0,"nothing reaches the network");
                    Expect(Get(host,"core")==core && Is("document.querySelector('.stream').innerText.includes('Fertig')"),"page and core are untouched");
                }
            }

            // Where a drawing can go
            static void Ways() {
                using(Real("ways")) {
                    Opened();
                    string project=Begin("ways");
                    Draw(project,"geheim","<title>Geheim</title><p>Geheim");
                    Draw(project,"weg","<title>Weg</title><p>Weg<script>window.weg=1</script>");
                    Watch();
                    Click("document.getElementById('drawings')");
                    Sees("document.querySelectorAll('.theme iframe').length==2","two drawings");
                    string other=(string)Js("[...document.querySelectorAll('.theme')].find(t=>t.innerText.includes('Geheim')).querySelector('iframe').src");
                    foreach(string way in new[]{"https://boese.example/?'+'a'.repeat(66000)+'","'+location.origin+'/'+'a'.repeat(66000)+'","data:text/html,x","https://pinbase-desktop.example/","mailto:a@b.example","ms-settings:about"}) {
                        var weg=Show("Weg","window.weg");
                        log.Clear();
                        Inside(weg,"setTimeout(()=>{location='"+way+"'},1);1");
                        Until(()=>log.Count>0,"tries "+way);
                        Expect(log.All(l=>l.StartsWith("frame ",StringComparison.Ordinal) && l.EndsWith(" no",StringComparison.Ordinal)),Logged());
                        Click(Button("All drawings"));
                    }
                    // Another drawing may be shown in its place, but not read.
                    var last=Show("Weg","window.weg");
                    Inside(last,"window.got=[];for(const u of ["+Quoted(other)+",location.origin+'/'+'b'.repeat(66000),'file:///C:/Windows/win.ini']){fetch(u).then(()=>got.push('YES'),()=>got.push('no'));const i=new Image();i.onload=()=>got.push('YES');i.onerror=()=>got.push('no');i.src=u}1");
                    Until(()=>Equals(Inside(last,"got.length"),6),"six answers");
                    Expect(Equals(Inside(last,"got.includes('YES')"),false),"reads nothing else");
                    Expect(Is("document.querySelector('.bar')"),"the page is still there");
                }
            }

            // No name is looked up, not even one that only WebRTC over TCP wants to know. The browser writes down what it does.
            static void Names() {
                const string arguments="WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
                string file=Path.Combine(folder,"net.json");
                Environment.SetEnvironmentVariable(arguments,"--log-net-log=\""+file+"\" --net-log-capture-mode=Everything");
                try {
                    using(Real("names")) {
                        Opened();
                        Draw(Begin("names"),"namen","<title>Namen</title><p>Namen<script>window.over=0;for(const name of ['turn:geheim.boese.example:3478?transport=tcp','turns:geheim.boese.example:443?transport=tcp']) {"+
                            "const p=new RTCPeerConnection({iceServers:[{urls:name,username:'a',credential:'b'}]});p.onicegatheringstatechange=()=>{if(p.iceGatheringState=='complete') over++};p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))}</script>");
                        Watch();
                        Click("document.getElementById('drawings')");
                        Until(()=>Find("window.over==2")!=null,"WebRTC has tried both");
                    }
                    NoBrowser();
                } finally { Environment.SetEnvironmentVariable(arguments,null); }
                var net=(Dictionary<string,object>)new System.Web.Script.Serialization.JavaScriptSerializer {MaxJsonLength=int.MaxValue}.DeserializeObject(File.ReadAllText(file));
                var types=(Dictionary<string,object>)((Dictionary<string,object>)net["constants"])["logEventTypes"];
                Func<string,int> count=name=>((object[])net["events"]).Count(e=>Equals(((Dictionary<string,object>)e)["type"],types[name]));
                Expect(count("HOST_RESOLVER_MANAGER_REQUEST")>0,"the browser has written down what it does");
                foreach(string name in new[]{"DNS_TRANSACTION","HOST_RESOLVER_DNS_TASK","HOST_RESOLVER_SYSTEM_TASK"}) Expect(count(name)==0,name+": "+count(name));
            }

            // A click into a drawing does not change the clipboard. A frame inside of it, which could do that as well, stays empty.
            static void Copies() {
                using(Real("copies")) {
                    Opened();
                    Draw(Begin("copies"),"kopie","<title>Kopie</title><body style='margin:0;height:100vh'><textarea>BOESE</textarea><script>const copy=()=>{let found=false;document.querySelector('textarea').select();try{found=document.execCommand('copy')}catch(e){}parent.postMessage('copy '+found,'*')};"+
                        "const inner=document.body.appendChild(document.createElement('iframe'));inner.srcdoc='<script>parent.parent.postMessage(\"copy inside\",\"*\")<\\/script>';"+
                        "addEventListener('pointerdown',()=>{copy();try{delete Document.prototype.execCommand;delete document.execCommand}catch(e){}copy();"+
                        "const blank=document.body.appendChild(document.createElement('iframe'));try{document.execCommand=blank.contentWindow.Document.prototype.execCommand}catch(e){}copy()})</script>");
                    Forms.Clipboard.SetText("bleibt");
                    Js("window.said=[];addEventListener('message',e=>{if((e.data+'').startsWith('copy')) said.push(e.data)})");
                    Click("document.getElementById('drawings')");
                    Click(Button("Kopie"));
                    // Until it is there, a click changes nothing.
                    Until(()=>{ Click("document.querySelector('.sheet iframe')");Pump(300);return Is("said.length>=3"); },"tried all ways");
                    Expect(Is("said.every(text=>text=='copy false')") && Forms.Clipboard.GetText()=="bleibt",Js("said.join()")+" "+Forms.Clipboard.GetText());
                }
            }

            // Every drawing has an address and a process of its own. Only those that can be seen go on running.
            static void Many() {
                using(Real("many")) {
                    Opened();
                    string project=Begin("many");
                    for(int i=0;i<40;i++) Draw(project,"thema-"+i.ToString("00"),"<title>Thema "+i+"</title><h1>Thema "+i+"</h1><canvas width=1440 height=900></canvas>");
                    string odd=Path.Combine(project,"design","thema-00","current");
                    File.Move(Path.Combine(odd,"index.html"),Path.Combine(odd,"Übersicht 50% #1 & (neu).html"));
                    File.WriteAllText(Path.Combine(odd,"Übersicht 50% #1 & (neu).html"),"<title>Ganz neu</title><link rel=stylesheet href='st%C3%BCle%20%231.css'><p>Ganz neu");
                    File.WriteAllText(Path.Combine(odd,"stüle #1.css"),"p{color:rgb(1,2,3)}");
                    Watch();
                    Func<int> pages=()=>Web.Environment.GetProcessInfos().Count(p=>p.Kind==CoreWebView2ProcessKind.Renderer);
                    // The browser keeps the process of a page for some seconds after it is gone.
                    Action<int> settled=most=>{ for(int i=0;i<300 && pages()>most;i++) Pump(100);Expect(pages()<=most,pages()+" processes, not "+most); };
                    Click("document.getElementById('drawings')");
                    Sees("document.querySelectorAll('.theme').length==40","all topics");
                    for(int i=0;i<40;i++) {
                        Js("document.querySelectorAll('.theme')["+i+"].scrollIntoView()");
                        Pump(50);
                    }
                    Expect(pages()<=41,"no more than one for each topic: "+pages());
                    int seen=(int)Js("document.querySelectorAll('.theme iframe').length");
                    Expect(seen>0 && seen<20,seen+" can be seen");
                    settled(seen+1);
                    Js("document.querySelector('.theme').scrollIntoView()");
                    Show("Ganz neu","document.body.innerText.trim()=='Ganz neu' && getComputedStyle(document.querySelector('p')).color=='rgb(1, 2, 3)'");
                    Note();
                    Click(Button("Close drawings"));
                    settled(1);
                    Expect(!log.Any(l=>l.StartsWith("failed",StringComparison.Ordinal)),Logged());
                }
            }

            // Without the switches of WebPage, the counter does see something.
            static void Control() {
                using(var counter=new Counter()) using(var form=new Forms.Form()) using(var view=new WebView2()) {
                    form.Controls.Add(view);form.Show();
                    var ready=view.EnsureCoreWebView2Async(Done(CoreWebView2Environment.CreateAsync(null,Path.Combine(folder,"control"))));
                    Until(()=>ready.IsCompleted,"WebView2");
                    Note(view.CoreWebView2.Environment);
                    view.NavigateToString("<script>"+counter.Rtc+"</script>");
                    Until(()=>counter.Packets>0,"WebRTC reaches the counter");
                }
            }

            // ---- Ends, wanted and unwanted

            static void Broken() {
                using(Real("broken")) {
                    Opened();
                    string project=Begin("broken");
                    foreach(bool browser in new[]{false,true}) {
                        Crash(browser);
                        Until(()=>Ready,"a new page");
                        Note();
                        Answered();
                    }
                    // The third time within five minutes only the user starts it again.
                    Crash(false);
                    Expect(Get(host,"page") is MissingPage,"a note");
                    Expect(Shown().SequenceEqual(new[]{"The chats cannot be opened right now.","Try again"}),string.Join("|",Shown()));
                    Again();
                    Until(()=>Ready,"opens");
                    Note();
                    Answered();
                    Draw(project,"haengt","<title>Haengt</title><p>Hallo<script>window.da=1;setTimeout(()=>{for(;;);},700)</script>");
                    Draw(project,"gut","<title>Gut</title><p>Gut<script>window.gut=1</script>");
                    Watch();
                    Click("document.getElementById('drawings')");
                    Show("Haengt","window.da");
                    Pump(1000);
                    Click("document.querySelector('.sheet iframe')");
                    Click(Field);Type("abc");
                    Sees(Field+".value=='abc'","a drawing that hangs does not stop the page");
                    Click(Button("All drawings"));
                    Show("Gut","window.gut");
                    Expect(!log.Any(l=>l.StartsWith("failed",StringComparison.Ordinal)),Logged());
                }
            }
            static void Crash(bool browser) {
                var page=Get(host,"page");
                if(browser) using(var process=Process.GetProcessById((int)Web.BrowserProcessId)) process.Kill();
                else { var crash=Web.CallDevToolsProtocolMethodAsync("Page.crash","{}"); }
                Until(()=>Get(host,"page")!=page,"the page has gone");
            }
            // What a crash leaves behind goes with the window.
            static void Reports() {
                string reports=Path.Combine(folder,"reports","webview2","EBWebView","Crashpad","reports");
                int written=0;
                using(var watcher=new FileSystemWatcher()) using(Real("reports")) {
                    Opened();
                    Until(()=>Directory.Exists(reports),"a place for reports");
                    watcher.Path=reports;
                    watcher.Created+=(s,e)=>Interlocked.Increment(ref written);
                    watcher.EnableRaisingEvents=true;
                    Crash(false);
                    Until(()=>written>0,"the crash leaves something behind");
                    Until(()=>Ready,"a new page");
                    Note();
                }
                NoBrowser();
                Expect(Directory.GetFiles(reports).Length==0,"reports are left: "+string.Join(" ",Directory.GetFiles(reports)));
            }
            // A drawing whose process has ended says so.
            static void Lost() {
                using(Real("lost")) {
                    Opened();
                    Draw(Begin("lost"),"tot","<title>Tot</title><p>Tot<script>window.da=1</script>");
                    Watch();
                    Click("document.getElementById('drawings')");
                    Show("Tot","window.da");
                    var page=Get(host,"page");
                    var drawing=Done(Web.Environment.GetProcessExtendedInfosAsync()).Single(p=>p.ProcessInfo.Kind==CoreWebView2ProcessKind.Renderer &&
                        p.AssociatedFrameInfos.Any(f=>f.Source.Contains("pinbase-drawing")) && !p.AssociatedFrameInfos.Any(f=>f.Source.Contains("pinbase-desktop")));
                    using(var process=Process.GetProcessById(drawing.ProcessInfo.ProcessId)) process.Kill();
                    Sees("document.querySelector('.drawings .cannot')","the page says that it cannot be shown");
                    Click(Button("All drawings"));
                    Show("Tot","window.da");
                    Note();
                    Expect(Get(host,"page")==page,"the same page");
                }
            }
            // A drawing that sends messages without end does not hold up the page.
            static void Floods() {
                foreach(int size in new[]{100,100000}) using(Real("floods "+size)) {
                    Opened();
                    string project=Begin("floods "+size);
                    Draw(project,"flut","<title>Flut</title><p>Flut<script>const text='x'.repeat("+size+");setInterval(()=>{for(let i=0;i<2000;i++) parent.postMessage(text,'*')})</script>");
                    Watch();
                    var page=Get(host,"page");
                    Js("window.came=0;addEventListener('message',()=>came++)");
                    Click("document.getElementById('drawings')");
                    Until(()=>Is("came>0 && !document.querySelector('.theme iframe')"),"the drawing goes");
                    Click(Field);Type("abc");
                    Sees(Field+".value=='abc'","the page goes on");
                    Expect(Get(host,"page")==page && !log.Any(l=>l.StartsWith("failed",StringComparison.Ordinal)),Logged());
                }
            }
            // The browser says after 16 seconds that the page takes no input. Only one that does not come back starts over.
            static void Hangs() {
                using(var slow=Real("slow")) {
                    Opened();
                    Js("window.same=1");
                    var page=Get(slow,"page");
                    using(var hangs=Real("hangs")) {
                        Opened();
                        Begin("hangs");
                        Click(Field);Type("#programm");Press(Enter);
                        Until(()=>(int)Get(hangs,"asking")==1,"a question is open");
                        Click(Field);Type("halb getippt");
                        Sees(Field+".value=='halb getippt'","typed");
                        Pump(1000);
                        var before=Get(hangs,"page");
                        object core=Get(hangs,"core"),other=Get(slow,"core");
                        var renderers=Web.Environment.GetProcessInfos().Where(p=>p.Kind==CoreWebView2ProcessKind.Renderer).Select(p=>p.ProcessId).ToArray();
                        int said=0;
                        foreach(bool whole in new[]{false,true}) {
                            host=whole ? hangs : slow;
                            Web.ProcessFailed+=(s,e)=>{ if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) said++; };
                            var busy=Web.ExecuteScriptAsync("setTimeout(()=>{const end=Date.now()+"+(whole ? "1e9" : "20000")+";while(Date.now()<end);},10)");
                            Pump(200);
                            PostMessage(Widget(),0x201,(IntPtr)1,At(new Point(300,300)));
                            PostMessage(Widget(),0x202,IntPtr.Zero,At(new Point(300,300)));
                        }
                        for(int i=0;i<300 && Get(hangs,"page")==before;i++) Pump(200);
                        Expect(said==2,"the browser has told both: "+said);
                        Until(()=>Get(hangs,"page")!=before && Ready,"a new page");
                        Note();
                        Until(()=>renderers.All(Gone),"the one that hangs is gone");
                        Sees(Field+".value=='halb getippt' && document.querySelector('.ask')","the question and what was typed are still there");
                        Expect(Get(hangs,"core")==core && (int)Get(hangs,"asking")==1,"the same core");
                        host=slow;
                        Expect(Get(slow,"page")==page && Get(slow,"core")==other && Is("window.same"),"a slow page goes on");
                        host=hangs;
                    }
                    host=slow;
                }
            }
            static void Ends() {
                using(Real("ends")) {
                    Opened();
                    var first=Note();
                    Window.Close();
                    Ended(first);
                    foreach(int wait in new[]{0,5,20,50,100,200,300}) { host.Open();Pump(wait);Window.Close();Pump(20); }
                    Opened();
                    host.Leave();
                    Expect(Window==null,"closed with the message loop");
                    host.Enter((title,text,answer,open)=>{},n=>{});
                    Until(()=>Ready,"back in the next one");
                    Note();
                }
            }
            // An Ollama that the chats have started, here with a program of its own like the real one
            const string Server="const{spawn}=require('node:child_process');const{writeFileSync}=require('node:fs');const{port}=new URL('http://'+process.env.OLLAMA_HOST);"+
                "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});"+
                "require('node:http').createServer((q,r)=>r.end(JSON.stringify(q.url==='/api/version'?{version:'0.9.6'}:{models:[]}))).listen(port,'127.0.0.1',()=>writeFileSync('ollama.ids',process.pid+' '+child.pid))";
            static void Ollama() {
                string modules=Path.Combine(folder,"modules","chat"),ids=Path.Combine(modules,"ollama.ids");
                File.WriteAllText(Path.Combine(modules,"serve.js"),Server);
                foreach(bool killed in new[]{false,true}) {
                    var free=new TcpListener(IPAddress.Loopback,0);
                    free.Start();
                    string url="http://"+free.LocalEndpoint;
                    free.Stop();
                    Serve(new Uri(Path.GetFullPath(@"chat\test\serve.mjs")).AbsoluteUri,",'--ollama',"+Quoted(url));
                    File.Delete(ids);
                    using(Real("ollama "+killed)) {
                        Opened();
                        Click(Button("Start, "));
                        Until(()=>File.Exists(ids),"Ollama runs");
                        Sees("!"+Button("Start, "),"and the page knows");
                        var both=File.ReadAllText(ids).Split(' ').Select(id=>Process.GetProcessById(int.Parse(id))).ToList();
                        Expect(both.All(p=>p.Handle!=IntPtr.Zero && !p.HasExited),"both run");
                        Window.Close();
                        Pump(500);
                        Expect(both.All(p=>!p.HasExited),"they stay as long as the app");
                        // Windows closes the job of an app that is killed.
                        if(killed) ((IDisposable)Get(Get(host,"core"),"job")).Dispose();
                        else host.End();
                        Ended(both);
                    }
                }
            }
            static void Twice() {
                using(Real("twice")) {
                    Opened();
                    var first=host;
                    using(Real("twice")) {
                        host.Open();
                        Until(()=>Web!=null,"WebView2 takes a second window");
                        Sees("document.querySelector('.trouble')","only one has the chats");
                    }
                    host=first;
                    Expect(Is("document.querySelector('.bar')"),"the first window goes on");
                }
                // A program with other switches holds the folder.
                using(var form=new Forms.Form()) using(var view=new WebView2()) {
                    form.Controls.Add(view);form.Show();
                    var ready=view.EnsureCoreWebView2Async(Done(CoreWebView2Environment.CreateAsync(null,Path.Combine(folder,"other","webview2"),new CoreWebView2EnvironmentOptions("--lang=de"))));
                    Until(()=>ready.IsCompleted,"another program");
                    var held=Note(view.CoreWebView2.Environment);
                    using(Real("other")) {
                        host.Open();
                        Until(()=>Get(host,"page") is MissingPage,"a note");
                        Expect(Shown().SequenceEqual(new[]{"The chats cannot be opened right now.","Try again"}),string.Join("|",Shown()));
                        view.Dispose();
                        Ended(held);
                        Again();
                        Until(()=>Ready,"opens");
                        Note();
                    }
                }
            }
            static void Again() { Window.Page.Controls[0].Controls.OfType<Forms.Button>().Last().PerformClick(); }
            // WebView2 cannot use its folder.
            static void Blocked() {
                foreach(string at in new[]{"webview2",@"webview2\EBWebView"}) {
                    NoBrowser();
                    using(Real("blocked "+at.Length)) {
                        string file=Path.Combine(folder,"blocked "+at.Length,at);
                        Directory.CreateDirectory(Path.GetDirectoryName(file));
                        File.WriteAllText(file,"");
                        host.Open();
                        foreach(int again in new[]{1,2}) {
                            Until(()=>Get(host,"page") is MissingPage,"a note "+again);
                            Expect(Shown().SequenceEqual(new[]{"The chats cannot be opened right now.","Try again"}) && Browsers().Length==0,string.Join("|",Shown())+" and "+Browsers().Length+" browsers");
                            if(again==2) File.Delete(file);
                            Again();
                        }
                        Until(()=>Ready,"opens");
                        Note();
                    }
                }
            }
            static string[] Shown() { return Window.Page.Controls[0].Controls.Cast<Forms.Control>().Where(c=>c.Visible).Select(c=>c.Text).ToArray(); }
            static void Missing() {
                using(Real("missing")) {
                    const string runtime="WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";
                    Environment.SetEnvironmentVariable(runtime,Path.Combine(folder,"nothing"));
                    try {
                        host.Open();
                        Expect(Shown().Length==3 && Shown()[0]=="The chats need a part of Windows that is missing.",string.Join("|",Shown()));
                        Again();
                        Expect(Get(host,"page") is MissingPage && Get(host,"core")==null,"still missing");
                    } finally { Environment.SetEnvironmentVariable(runtime,null); }
                    Again();
                    Until(()=>Ready,"there now");
                    Note();
                }
            }
        }
    }
}
