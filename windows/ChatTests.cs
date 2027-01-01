using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using Forms=System.Windows.Forms;
using Image=System.Drawing.Image;

namespace Pinbase {
    // Stands in for the page: keeps what it hears and says what a test tells it to.
    sealed class TestPage:IChatPage {
        internal readonly List<string> Heard=new List<string>();
        internal double Factor;
        internal bool Closed;
        public event Action<string> Said;
        public void Say(string text) { Heard.Add(text); }
        public void Zoom(double factor) { Factor=factor; }
        public void Focus() {}
        public void Close() { Closed=true; }
        internal void Tell(string text) { Said(text); }
    }

    // The window of the chats, its core and how both live with the rest of the app. Runs on a desktop of its own that
    // nobody sees, with its own folder and registry. Arguments: the app and node.exe.
    static partial class ChatTests {
        const BindingFlags Any=BindingFlags.Instance|BindingFlags.Static|BindingFlags.NonPublic|BindingFlags.Public;
        // Stands in for chat/main.mjs: notes what it hears and does what the page asks for.
        const string Core=@"
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const args = process.argv.slice(2), root = args[1]
const say = m => process.stdout.write((typeof m === 'string' ? m : JSON.stringify(m)) + '\n')
const note = line => appendFileSync(root + '.heard', line + '\n')
note('start ' + JSON.stringify(args))
createInterface({ input: process.stdin }).on('line', line => {
  if (line.length < 5000) note(line)
  if (!line.startsWith('{')) return
  const m = JSON.parse(line)
  if (m.host === 'quit') process.exit(0)
  if (m.page === undefined) return
  let asked
  try { asked = JSON.parse(m.page) } catch { return }
  const { id, do: what, text } = asked
  if (what === 'say') say(text)
  if (what === 'big') say({ re: id, ok: 'x'.repeat(3e6) })
  if (what === 'crash') process.exit(1)
  if (what === 'key') say({ re: id, ok: process.env.ANTHROPIC_API_KEY === 'sk-erfunden-0815' })
  if (what === 'child') {
    const child = spawn(args[5], ['--run', process.execPath, '-e', 'console.log(process.pid);setInterval(()=>{},1000)'])
    child.stdout.once('data', pid => say({ re: id, ok: +pid }))
  }
  if (what === 'hello') say({ re: id, ok: text })
})
";
        [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
        struct Startup { public int Size;public string A,Desktop,Title;public int X,Y,W,H,C,R,F,Flags;public short Show,Z;public IntPtr B,Input,Output,Error; }
        [StructLayout(LayoutKind.Sequential)]
        struct Started { public IntPtr Process,Thread;public int Id,ThreadId; }
        [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        static extern IntPtr CreateDesktop(string name,IntPtr a,IntPtr b,int flags,uint access,IntPtr security);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        static extern bool CreateProcess(string program,string line,IntPtr a,IntPtr b,bool inherit,uint flags,IntPtr environment,string folder,ref Startup start,out Started started);
        [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
        [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
        [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out int code);
        [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);

        static readonly string[] KeyNames={"ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN"};
        static readonly JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=int.MaxValue};
        static string app,node,folder;
        static readonly List<TestPage> pages=new List<TestPage>();
        static TestPage Page { get { return pages.Last(); } }

        [STAThread]
        static int Main(string[] args) {
            // Stands in for a sign-in. With a key of this PC it ends at once.
            if(args.Length==1) { if(!KeyNames.Any(k=>Environment.GetEnvironmentVariable(k)!=null)) Thread.Sleep(60000);return 0; }
            // A real key has no place in a test.
            foreach(string name in KeyNames) Environment.SetEnvironmentVariable(name,null);
            if(args.Length==2) return Hide(args);
#if WEBVIEW
            if(args.Length==4) return Incomplete(args);
#endif
            app=Path.GetFullPath(args[0]);node=args[1];
            folder=Path.Combine(Path.GetTempPath(),"Pinbase-Chats-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path.Combine(folder,"modules","chat"));
            File.WriteAllText(Path.Combine(folder,"modules","chat","main.mjs"),Core);
            try {
                Forms.Application.EnableVisualStyles();
                foreach(var test in new Action[]{Frame,Place,Note,Messages,Choices,SignIn,KeyOfPc,Crashes,Files,Resting,Ending,Loops,Notices,Starts,Welcome,
#if WEBVIEW
                    Incomplete,
#endif
                }) {
                    test();
                    Console.WriteLine("Chats: "+test.Method.Name.ToLowerInvariant()+" passed.");
                }
                return 0;
            } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
            finally { Directory.Delete(folder,true); }
        }
        static int Hide(string[] args,string station="") {
            string exe=Assembly.GetExecutingAssembly().Location,name="PinbaseChatTests"+Process.GetCurrentProcess().Id;
            if(CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x10000000,IntPtr.Zero)==IntPtr.Zero) throw new Win32Exception();
            var start=new Startup {Desktop=station+name,Flags=0x100,Input=GetStdHandle(-10),Output=GetStdHandle(-11),Error=GetStdHandle(-12)};
            start.Size=Marshal.SizeOf(start);
            Started run;
            if(!CreateProcess(exe,"\""+exe+"\" \""+args[0]+"\" \""+args[1]+"\" run",IntPtr.Zero,IntPtr.Zero,true,0,IntPtr.Zero,null,ref start,out run)) throw new Win32Exception();
            if(WaitForSingleObject(run.Process,600000)!=0) { TerminateProcess(run.Process,1);Console.Error.WriteLine("Chats: no end after ten minutes"); }
            int code;
            GetExitCodeProcess(run.Process,out code);
            return code;
        }

        // ---- Tools

        static void Expect(bool ok,string message) { if(!ok) throw new Exception(message); }
        static object Get(object target,string key) { return target.GetType().GetField(key,Any).GetValue(target); }
        static void Set(object target,string key,object value) { target.GetType().GetField(key,Any).SetValue(target,value); }
        static object Call(object target,string key,params object[] args) { return target.GetType().GetMethod(key,Any).Invoke(target,args); }
        // A busy PC needs much longer than an idle one.
        static void Until(Func<bool> done,string message) {
            for(var end=DateTime.UtcNow.AddSeconds(60);!done();Thread.Sleep(5)) {
                if(DateTime.UtcNow>end) throw new Exception("Waited in vain: "+message);
                Forms.Application.DoEvents();
            }
        }
        static void Pump(int milliseconds) {
            for(var end=DateTime.UtcNow.AddMilliseconds(milliseconds);DateTime.UtcNow<end;Thread.Sleep(5)) Forms.Application.DoEvents();
        }
        static string Quoted(object value) { return json.Serialize(value); }
        static ChatHost Host(string name) {
            string root=Path.Combine(folder,name);
            Directory.CreateDirectory(root);
            var host=new ChatHost((de,en)=>en,SystemIcons.Application,root,Path.Combine(folder,"modules"),node,app);
            Set(host,"makePage",(Func<ChatHost,ChatFrame,IChatPage>)((h,frame)=>{ pages.Add(new TestPage());return Page; }));
            Set(host,"browse",(Action<string>)(url=>{throw new Exception("no browser in a test");}));
            Set(host,"confirm",(Func<string,bool>)(text=>{throw new Exception("not asked");}));
            Set(host,"inFront",(Func<bool>)(()=>false));
            Set(host,"pasted",(Func<Image>)(()=>null));
            return host;
        }
        static ChatHost Alone(string name) {
            var host=Host(name);
            host.Enter((title,text,answer,open)=>{},n=>{});
            return host;
        }
        static string[] Heard(string name) {
            string file=Path.Combine(folder,name,"chats.heard");
            if(!File.Exists(file)) return new string[0];
            // The core goes on writing meanwhile.
            using(var reader=new StreamReader(new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite)))
                return reader.ReadToEnd().Split(new[]{'\n'},StringSplitOptions.RemoveEmptyEntries);
        }
        static int Runs(string name) { return Heard(name).Count(l=>l.StartsWith("start ")); }
        static void Do(string what,object text=null,int id=1) { Page.Tell("{\"id\":"+id+",\"do\":\""+what+"\",\"text\":"+Quoted(text)+"}"); }
        // The core sends this line.
        static void Says(object message) { Do("say",message is string ? message : Quoted(message)); }
        static bool Has(string start) { return Page.Heard.Any(l=>l.StartsWith(start)); }
        static bool Gone(int id) { try { using(var p=Process.GetProcessById(id)) return p.WaitForExit(0); } catch(ArgumentException) { return true; } }

        // ---- The window

        static void Frame() {
            using(var frame=ChatFrame.Create(SystemIcons.Application,null)) {
                Func<Forms.Control,int,int,int> hit=(on,x,y)=>{
                    var p=on.PointToScreen(new System.Drawing.Point(x,y));
                    return (int)Native.SendMessage(on.Handle,0x84,IntPtr.Zero,(IntPtr)(((p.Y&0xFFFF)<<16)|(p.X&0xFFFF)));
                };
                Action<int,int> click=(down,up)=>{
                    Native.SendMessage(frame.Buttons.Handle,0xA1,(IntPtr)down,IntPtr.Zero);
                    Native.SendMessage(frame.Buttons.Handle,0xA2,(IntPtr)up,IntPtr.Zero);
                    Forms.Application.DoEvents();
                };
                frame.Front();
                Forms.Application.DoEvents();
                int cell=frame.Buttons.Cell;
                Expect(string.Join(",",Enumerable.Range(0,3).Select(i=>hit(frame.Buttons,i*cell+cell/2,10)))=="8,9,20","Windows knows the three buttons");
                Expect(frame.Buttons.Right==frame.ClientSize.Width && frame.Page.Width==frame.ClientSize.Width && frame.Page.Bottom==frame.ClientSize.Height,"the page fills the window");
                Expect(hit(frame,300,1)==12 && hit(frame,2,1)==13 && hit(frame,300,20)==2 && hit(frame,300,300)==1,"edge, corner, title and content");
                string before=frame.Place();
                click(8,9);
                Expect(frame.Place()==before && frame.WindowState==Forms.FormWindowState.Normal,"let go on another button");
                click(9,9);
                Expect(frame.WindowState==Forms.FormWindowState.Maximized && frame.Place()==before.Substring(0,before.Length-1)+"1" && frame.Buttons.Top==0,"maximized");
                click(9,9);
                Expect(frame.Place()==before,"and back to the same place");
                for(int i=0;i<3;i++) { click(8,8);Expect(frame.WindowState==Forms.FormWindowState.Minimized,"minimized");frame.Front();Forms.Application.DoEvents(); }
                Expect(frame.Place()==before && frame.WindowState==Forms.FormWindowState.Normal,"three times small, same size");
                click(9,9);click(8,8);frame.Front();Forms.Application.DoEvents();
                Expect(frame.WindowState==Forms.FormWindowState.Maximized,"comes back maximized");
                click(9,9);
                Native.SetWindowPos(frame.Handle,IntPtr.Zero,0,0,100,100,0x2|0x4|0x10);
                Forms.Application.DoEvents();
                Expect(frame.ClientSize.Width>=frame.Scaled(640) && frame.Page.Height>=frame.Scaled(480) && frame.ClientSize.Width<frame.Scaled(660),"smallest size: "+frame.ClientSize);
                bool closed=false;
                frame.FormClosed+=(s,e)=>closed=true;
                click(20,20);
                Expect(closed,"closed");
            }
        }
        static void Place() {
            var area=Forms.Screen.PrimaryScreen.WorkingArea;
            Func<string,string> opened=place=>{ using(var frame=ChatFrame.Create(SystemIcons.Application,place)) { frame.Front();Forms.Application.DoEvents();return frame.Place(); } };
            string normal=string.Join(",",area.Left+50,area.Top+60,area.Left+950,area.Top+760,0);
            Expect(opened(normal)==normal,"same place");
            string max=normal.Substring(0,normal.Length-1)+"1";
            Expect(opened(max)==max,"same place, maximized: "+opened(max));
            var away=opened("50000,50000,50900,50700,0").Split(',').Select(int.Parse).ToArray();
            Expect(area.Contains(new Rectangle(away[0],away[1],900,700)) && away[2]-away[0]==900,"a screen that is gone: "+string.Join(",",away));
            var huge=opened("0,0,9000,9000,0").Split(',').Select(int.Parse).ToArray();
            Expect(huge[2]-huge[0]==area.Width && huge[3]-huge[1]==area.Height,"not larger than the screen");
            foreach(string bad in new[]{"","1,2","a,b,c,d,e","9,9,1,1,0"}) Expect(opened(bad)==opened(null),"unreadable: "+bad);
            using(var host=Alone("place")) {
                host.Open();
                Page.Tell("{\"host\":\"zoom\",\"value\":1.25}");
                foreach(string bad in new[]{"0.1","9","\"2\"","null","1e999"}) Page.Tell("{\"host\":\"zoom\",\"value\":"+bad+"}");
                Expect(Page.Factor==1.25,"size of the page");
                Native.SetWindowPos(((ChatFrame)Get(host,"frame")).Handle,IntPtr.Zero,area.Left+20,area.Top+30,800,600,0x4|0x10);
            }
            using(var host=Alone("place")) {
                Expect(!host.Known,"having seen the window is not using it");
                host.Open();
                Expect(((ChatFrame)Get(host,"frame")).Place()==string.Join(",",area.Left+20,area.Top+30,area.Left+820,area.Top+630,0) && Page.Factor==1.25,"kept over a restart");
            }
        }
        // Without WebView2 there is a note in place of the page.
        static void Note() {
            using(var host=Alone("note")) {
                string opened=null;
                Set(host,"browse",(Action<string>)(url=>opened=url));
                Set(host,"makePage",(Func<ChatHost,ChatFrame,IChatPage>)((h,frame)=>new MissingPage(h,frame,Lack.Windows)));
                host.Open();
                Func<List<Forms.Button>> buttons=()=>((ChatFrame)Get(host,"frame")).Page.Controls[0].Controls.OfType<Forms.Button>().ToList();
                buttons()[0].PerformClick();
                Expect(opened!=null && opened.StartsWith("https://developer.microsoft.com/"),"leads to Microsoft");
                var before=Get(host,"page");
                buttons()[1].PerformClick();
                Expect(Get(host,"page")!=before && buttons().Count==2,"looks again");
                Expect(Runs("note")==0,"no core for it");
            }
        }

#if WEBVIEW
        // A virus scanner can take away or block any of the three files of WebView2. A copy of this program runs without it.
        static void Incomplete() {
            string own=Assembly.GetExecutingAssembly().Location;
            var files=Directory.GetFiles(Path.GetDirectoryName(own),"*WebView2*.dll");
            Expect(files.Length==3,"three files: "+string.Join("|",files));
            foreach(string gone in files) foreach(bool blocked in new[]{false,true}) {
                string place=Path.Combine(folder,"without "+Path.GetFileName(gone)+blocked),exe=Path.Combine(place,Path.GetFileName(own));
                Directory.CreateDirectory(place);
                foreach(string file in files.Where(f=>f!=gone).Concat(new[]{own})) File.Copy(file,Path.Combine(place,Path.GetFileName(file)));
                if(blocked) File.WriteAllText(Path.Combine(place,Path.GetFileName(gone)),"");
                var start=new ProcessStartInfo(exe,"\""+app+"\" \""+node+"\" \""+gone+"\" \""+place+"\"") {UseShellExecute=false};
                using(var job=new Job()) using(var run=Process.Start(start)) {
                    job.Add(run.Handle);
                    Expect(run.WaitForExit(30000) && run.ExitCode==0,"without "+Path.GetFileName(gone));
                }
            }
        }
        static int Incomplete(string[] args) {
            app=args[0];node=args[1];folder=args[3];
            try {
                string opened=null;
                using(var host=Alone("chats")) {
                    Set(host,"browse",(Action<string>)(url=>opened=url));
                    Set(host,"makePage",(Func<ChatHost,ChatFrame,IChatPage>)ChatPage.Create);
                    Expect(!ChatHost.Check(),"the check of a build finds it");
                    host.Open();
                    Func<Forms.Control[]> shown=()=>((ChatFrame)Get(host,"frame")).Page.Controls[0].Controls.Cast<Forms.Control>().Where(c=>c.Visible).ToArray();
                    string text=string.Join("|",shown().Select(c=>c.Text));
                    Expect(text=="Pinbase Desktop is incomplete. Install it again.|Download|Check again",text);
                    ((Forms.Button)shown()[1]).PerformClick();
                    Expect(opened=="https://pinbase.app/en/downloads","leads to the download");
                    ((Forms.Button)shown()[2]).PerformClick();
                    Expect(shown().Length==3,"still incomplete");
                    string back=Path.Combine(folder,Path.GetFileName(args[2]));
                    if(File.Exists(back)) return 0;
                    File.Copy(args[2],back);
                    ((Forms.Button)shown()[2]).PerformClick();
                    Expect(!(Get(host,"page") is MissingPage),"the file is back");
                }
                return 0;
            } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
        }
#endif

        // ---- What the page may say

        static void Messages() {
            using(var host=Alone("messages")) {
                var links=new List<string>();
                Set(host,"browse",(Action<string>)links.Add);
                host.Open();
                Pump(50);
                Expect(Runs("messages")==0,"the core waits for the first line");
                string text="ü 文 😀 \u2028 \"\\ \r\n {\"host\":\"quit\"}";
                Do("hello",text);
                Until(()=>Has("{\"re\":1"),"answer");
                Expect((string)((Dictionary<string,object>)json.DeserializeObject(Page.Heard[0]))["ok"]==text,"every letter there and back");
                Expect(Heard("messages")[0].Contains("--root") && Heard("messages")[0].Contains(Quoted(app).Trim('"')) && Heard("messages")[0].Contains("\"en\""),"arguments of the core");
                int known=Heard("messages").Length;
                // Line breaks in a message of the page stay inside its text.
                Page.Tell("{\"id\":2,\n\"do\":\"hello\",\n\"text\":1}\n{\"host\":\"quit\"}\n");
                foreach(string bad in new[]{"{\"host\":\"picked\",\"id\":1,\"kind\":\"folder\",\"paths\":[\"C:\\\\\"]}","{\"host\":\"quit\"}","{\"host\":\"file\",\"id\":1,\"path\":\"/x\"}","{\"host\":\"path\",\"value\":\"C:\\\\\"}",
                    "{\"host\":\"url\",\"host\":\"quit\"}","{\"host\":\"","{\"host\":\"pick\"}","{\"host\":\"pick\",\"id\":\"1\",\"kind\":\"folder\"}"," {\"id\":1}","{ \"id\":1}","{\"page\":\"x\"}","quit","","[]"}) Page.Tell(bad);
                Do("hello",new string('x',1024*1024));
                Do("hello",new string('ü',600*1024));
                Do("hello","end",3);
                Until(()=>Heard("messages").Any(l=>l.Contains("end")),"still there");
                var lines=Heard("messages").Skip(known).ToArray();
                Expect(lines.Length==2 && lines.All(l=>l.StartsWith("{\"page\":\"")),"nothing of that reached the core as a message of the app: "+string.Join("\n",lines));
                Expect(Runs("messages")==1,"nor ended it");

                foreach(string url in new[]{"file:///C:/Windows/System32/calc.exe","C:\\Windows\\System32\\calc.exe","javascript:alert(1)","ms-settings:startupapps","//x","relative","\\\\server\\share","https://a.example/"+new string('x',2000)})
                    Page.Tell("{\"host\":\"url\",\"url\":"+Quoted(url)+"}");
                Page.Tell("{\"host\":\"url\"}");
                Expect(links.Count==0,"only web addresses open: "+string.Join(" ",links));
                Page.Tell("{\"host\":\"url\",\"url\":\"https://a.example/x?y=\\\"&z\"}");
                Expect(links.Count==1 && links[0]=="https://a.example/x?y=%22&z","opens "+string.Join(" ",links));

                Do("big",null,4);
                Until(()=>Has("{\"re\":4"),"a line of three million letters");
            }
        }
        static void Choices() {
            using(var host=Alone("choices")) {
                host.Open();
                Do("hello");
                Until(()=>Has("{\"re\":1"),"core");
                Page.Heard.Clear();
                string folderPath=@"D:\Arbeit ü\rezeptbuch";
                Set(host,"pickFolder",(Func<Forms.IWin32Window,string>)(owner=>folderPath));
                Set(host,"pickFiles",(Func<Forms.IWin32Window,string[]>)(owner=>{
                    // A second request while the window of Windows is open does not open another one.
                    Page.Tell("{\"host\":\"pick\",\"id\":21,\"kind\":\"folder\"}");
                    return new[]{@"C:\a.txt",@"C:\b.txt"};
                }));
                Page.Tell("{\"host\":\"pick\",\"id\":20,\"kind\":\"folder\",\"for\":\"x\"}");
                Page.Tell("{\"host\":\"pick\",\"id\":22,\"kind\":\"files\",\"for\":\"p-3\"}");
                Page.Tell("{\"host\":\"pick\",\"id\":23,\"kind\":\"files\",\"for\":\""+new string('x',2001)+"\"}");
                folderPath=null;
                Page.Tell("{\"host\":\"pick\",\"id\":24,\"kind\":\"folder\"}");
                Page.Tell("{\"host\":\"paste\",\"id\":25,\"for\":\"c\"}");
                Set(host,"pasted",(Func<Image>)(()=>new Bitmap(3,2)));
                Page.Tell("{\"host\":\"paste\",\"id\":26,\"for\":\"c\"}");
                Set(host,"pasted",(Func<Image>)(()=>{throw new ExternalException();}));
                Page.Tell("{\"host\":\"paste\",\"id\":27,\"for\":\"c\"}");
                Until(()=>Heard("choices").Count(l=>l.StartsWith("{\"host\":\"picked\""))==7,"seven answers");
                var got=Heard("choices").Where(l=>l.StartsWith("{\"host\":\"picked\"")).Select(l=>(Dictionary<string,object>)json.DeserializeObject(l)).ToDictionary(m=>(int)m["id"]);
                Func<int,string> paths=id=>string.Join("|",((object[])got[id]["paths"]));
                Expect(paths(20)==@"D:\Arbeit ü\rezeptbuch" && (string)got[20]["kind"]=="folder" && got[20]["for"]==null,"folder");
                Expect(paths(22)==@"C:\a.txt|C:\b.txt" && (string)got[22]["for"]=="p-3" && paths(21)=="","files, one window at a time");
                Expect(!got.ContainsKey(23) && paths(24)=="" && paths(25)=="" && paths(27)=="","changed their mind, or no image");
                string image=paths(26);
                Expect(Path.GetDirectoryName(image)==Path.Combine(folder,"choices","chats",".paste") && (string)got[26]["kind"]=="files","pasted image");
                using(var file=Image.FromFile(image)) Expect(file.Width==3 && file.RawFormat.Equals(System.Drawing.Imaging.ImageFormat.Png),"as PNG");
                Expect(Page.Heard.Count==0,"the page hears nothing of it");
            }
        }
        // The core hands the key of this PC to Claude Code if the user wants that. A sign-in never needs it.
        static void KeyOfPc() {
            foreach(string name in KeyNames) Environment.SetEnvironmentVariable(name,"sk-erfunden-0815");
            try {
                using(var host=Alone("key")) {
                    host.Open();
                    Do("key",null,31);
                    Until(()=>Page.Heard.Contains("{\"re\":31,\"ok\":true}"),"the core has the key");
                    foreach(string agent in new[]{"claude","codex"}) {
                        Says(new{host="console",agent=agent,exe=Assembly.GetExecutingAssembly().Location,args=new[]{"login"}});
                        Until(()=>Get(host,"signing") as string==agent && Get(host,"console")!=null,"open");
                        Expect(!((Process)Get(host,"console")).WaitForExit(1500),"the sign-in has no key");
                    }
                    Expect(KeyNames.All(k=>Environment.GetEnvironmentVariable(k)=="sk-erfunden-0815"),"the next core gets it again");
                }
            } finally { foreach(string name in KeyNames) Environment.SetEnvironmentVariable(name,null); }
        }
        static void SignIn() {
            using(var host=Alone("signin")) {
                string exe=Assembly.GetExecutingAssembly().Location;
                Func<Process> open=()=>(Process)Get(host,"console");
                Func<int> ends=()=>Heard("signin").Count(l=>l.StartsWith("{\"host\":\"consoleEnd\""));
                host.Open();
                foreach(var bad in new object[]{new{host="console",agent="claude",exe=exe,args=new[]{"auth login"}},new{host="console",agent="claude",exe=exe,args=new[]{"a&b"}},
                    new{host="console",agent="claude",exe="claude.exe",args=new[]{"auth"}},new{host="console",agent="claude",exe=@"C:\missing\claude.exe",args=new[]{"auth"}}}) {
                    int before=ends();
                    Says(bad);
                    Until(()=>ends()==before+1,"refused");
                    Expect(open()==null,"nothing opened");
                }
                Says(new{host="console",agent="claude",exe=exe,args=new[]{"auth-1_x"}});
                Until(()=>open()!=null,"open");
                int first=open().Id;
                Says(new{host="console",agent="claude",exe=exe,args=new[]{"auth"}});
                Until(()=>open()!=null && open().Id!=first,"again");
                Until(()=>Gone(first),"the first one is gone");
                Pump(100);
                Expect(ends()==4,"the core still waits for the same agent");
                int second=open().Id;
                Says(new{host="console",agent="codex",exe=exe,args=new[]{"login"}});
                Until(()=>ends()==5 && Gone(second),"another agent ends the first sign-in");
                Expect(Heard("signin").Last(l=>l.StartsWith("{\"host\":\"consoleEnd\"")).Contains("claude"),"and says so");
                open().Kill();
                Until(()=>ends()==6 && open()==null,"closed by the user");
                Says(new{host="console",agent="claude",exe=exe,args=new[]{"auth"}});
                Until(()=>open()!=null,"open again");
                int last=open().Id;
                Says(new{host="console",agent="claude"});
                Until(()=>ends()==7 && Gone(last),"cancelled");
            }
        }

        // ---- The core

        static void Crashes() {
            var host=Alone("crashes");
            int waiting=-1;
            host.Leave();
            host.Enter((title,text,answer,open)=>{},n=>waiting=n);
            host.Open();
            Do("child",null,5);
            Until(()=>Has("{\"re\":5"),"an agent runs");
            int agent=(int)((Dictionary<string,object>)json.DeserializeObject(Page.Heard.Last()))["ok"];
            Says(new{host="state",working=1,asking=2,loading=false});
            Until(()=>waiting==2,"two wait");
            Expect(!Gone(agent),"alive");
            for(int i=1;i<=2;i++) {
                Page.Heard.Clear();
                Do("crash");
                Until(()=>Page.Heard.Contains("{\"on\":\"core\"}"),"the page starts over");
                Expect(waiting==0,"nobody waits any more");
                if(i==1) Until(()=>Gone(agent),"what the core had started is gone");
                Do("hello",null,6);
                Until(()=>Has("{\"re\":6"),"a new core");
                Expect(Runs("crashes")==i+1,"one each time");
            }
            Page.Heard.Clear();
            Do("crash");
            Until(()=>Page.Heard.Contains("{\"on\":\"down\"}"),"gives up after three");
            Do("hello");
            Pump(200);
            Expect(Runs("crashes")==3 && Page.Heard.Count==2 && Page.Heard.Last()=="{\"on\":\"down\"}","stays down and says so");
            Page.Tell("{\"host\":\"retry\"}");
            Expect(Page.Heard.Last()=="{\"on\":\"core\"}","tries again");
            Do("hello",null,7);
            Until(()=>Has("{\"re\":7"),"works again");
            for(int i=1;i<=3;i++) {
                Do("crash");
                Until(()=>Page.Heard.Last()==(i<3 ? "{\"on\":\"core\"}" : "{\"on\":\"down\"}"),"down once more "+i);
                Page.Heard.Add("");
            }
            ((ChatFrame)Get(host,"frame")).Close();
            host.Open();
            Do("hello",null,8);
            Until(()=>Has("{\"re\":8"),"a new window works again");
            host.Dispose();
            Expect(Heard("crashes").Last()=="{\"host\":\"quit\"}","ends in order");

            // The same if it cannot even start
            using(host=Alone("nostart")) {
                Set(host,"node",@"C:\missing\node.exe");
                host.Open();
                for(int i=1;i<=3;i++) {
                    Do("hello");
                    Until(()=>Page.Heard.Count==i,"no core "+i);
                }
                Expect(Page.Heard.Last()=="{\"on\":\"down\"}","no core at all");
            }
        }
        static void Files() {
            using(var host=Alone("files")) {
                host.Open();
                Do("hello");
                Until(()=>Has("{\"re\":1"),"core");
                var got=new Dictionary<string,object>();
                Action<string> fetch=path=>host.Fetch(path,m=>got[path]=m==null ? null : m["body"]);
                fetch("/k/a.html");fetch("/k/b.html");
                Until(()=>Heard("files").Count(l=>l.StartsWith("{\"host\":\"file\""))==2,"asked for");
                Says(new{host="file",id=2,status=200,type="text/html",headers=new{},body=new string('A',900000)});
                Says(new{host="file",id=99,status=200});
                Until(()=>got.ContainsKey("/k/b.html"),"answer");
                Expect(got["/k/b.html"]!=null && ((string)got["/k/b.html"]).Length==900000 && !got.ContainsKey("/k/a.html"),"each its own");
                Do("crash");
                Until(()=>got.ContainsKey("/k/a.html"),"no answer any more");
                Expect(got["/k/a.html"]==null,"nothing");
                Set(host,"fileWait",50);
                fetch("/k/c.html");
                Until(()=>got.ContainsKey("/k/c.html"),"not in time");
                Expect(got["/k/c.html"]==null,"nothing either");
            }
        }
        // Without a window, the core goes on as long as somebody works or waits.
        static void Resting() {
            var host=Host("resting");
            Set(host,"restAfter",100);
            host.Enter((title,text,answer,open)=>{},n=>{});
            using(host) {
                host.Open();
                Do("hello");
                Until(()=>Has("{\"re\":1"),"core");
                Says(new{host="state",working=1,asking=0,loading=false});
                Until(()=>(int)Get(host,"working")==1,"works");
                var page=Page;
                ((ChatFrame)Get(host,"frame")).Close();
                Expect(page.Closed,"the page is gone");
                Pump(400);
                Expect(Get(host,"core")!=null,"still works");
                Call(Get(host,"core"),"Write","{\"page\":"+Quoted("{\"do\":\"say\",\"text\":"+Quoted("{\"host\":\"state\",\"loading\":true,\"working\":0,\"asking\":0}")+"}")+"}");
                Until(()=>(bool)Get(host,"loading"),"downloads the local AI");
                Pump(400);
                Expect(Get(host,"core")!=null,"still downloads");
                Call(Get(host,"core"),"Write","{\"page\":"+Quoted("{\"do\":\"say\",\"text\":"+Quoted("{\"host\":\"state\",\"loading\":false,\"working\":0,\"asking\":0}")+"}")+"}");
                Until(()=>Get(host,"core")==null,"rests");
                Expect(Heard("resting").Last()=="{\"host\":\"quit\"}","in order");
                host.Open();
                Do("hello",null,2);
                Until(()=>Has("{\"re\":2"),"a new one with the window");
                Pump(300);
                Expect(Get(host,"core")!=null && Runs("resting")==2,"stays with the window");
            }
        }
        static void Ending() {
            var host=Alone("ending");
            Expect(host.MayEnd(),"nothing runs");
            host.Open();
            Do("child",null,5);
            Until(()=>Has("{\"re\":5"),"an agent runs");
            int agent=(int)((Dictionary<string,object>)json.DeserializeObject(Page.Heard.Last()))["ok"];
            string asked=null;
            bool yes=false;
            Set(host,"confirm",(Func<string,bool>)(text=>{asked=text;return yes;}));
            Expect(host.MayEnd() && asked==null,"no question without work");
            Says(new{host="state",working=0,asking=0,loading=true});
            Until(()=>(bool)Get(host,"loading"),"downloads the local AI");
            Expect(!host.MayEnd() && asked=="The local AI is still downloading. Quit anyway?","asks: "+asked);
            Says(new{host="state",working=1,asking=0,loading=false});
            Until(()=>(int)Get(host,"working")==1,"works");
            Expect(!host.MayEnd() && asked=="1 chat is not finished. Quit anyway?","asks: "+asked);
            Says(new{host="state",working=1,asking=1,loading=false});
            Until(()=>(int)Get(host,"asking")==1,"one waits as well");
            yes=true;
            Expect(host.MayEnd() && asked=="2 chats are not finished. Quit anyway?","asks: "+asked);
            host.End();
            Expect(Heard("ending").Last()=="{\"host\":\"quit\"}" && Get(host,"core")==null && Get(host,"frame")==null,"ended in order");
            Until(()=>Gone(agent),"nothing holds the program");
            host.Open();
            Expect(Get(host,"frame")==null,"no window afterwards");
            host.Dispose();
            // One that does not listen
            File.WriteAllText(Path.Combine(folder,"modules","chat","main.mjs"),"process.stdin.resume();setInterval(()=>{},1000)");
            try {
                host=Host("deaf");
                Set(host,"endWait",200);
                host.Enter((title,text,answer,open)=>{},n=>{});
                host.Open();
                Do("hello");
                var core=(Process)Get(Get(host,"core"),"process");
                int id=core.Id;
                host.Dispose();
                Until(()=>Gone(id),"ended by force");
            } finally { File.WriteAllText(Path.Combine(folder,"modules","chat","main.mjs"),Core); }
        }

        // ---- With the rest of the app

        static ConnectDesktop Desktop(TestRegistry registry) {
            return (ConnectDesktop)Activator.CreateInstance(typeof(ConnectDesktop),BindingFlags.Instance|BindingFlags.NonPublic,null,new object[]{new Autostart(registry.Root,app)},null);
        }
        static void Tell(ConnectDesktop desktop,object message) { Call(desktop,"OnMessage",Quoted(message)); }
        static System.Windows.Controls.Button Row(ConnectDesktop desktop,string name) { return (System.Windows.Controls.Button)((Window)Get(Get(desktop,"menu"),"window")).FindName(name); }
        static void Press(System.Windows.Controls.Button button) { button.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent)); }
        static readonly FieldInfo chats=typeof(ConnectDesktop).GetField("chats",Any);
        static void With(string name,Action<ChatHost,TestRegistry> test) {
            using(var registry=new TestRegistry()) using(var host=Host(name)) {
                // The question about starting with Windows has its own tests.
                new Autostart(registry.Root,app).Asked();
                chats.SetValue(null,host);
                try { test(host,registry); } finally { chats.SetValue(null,null); }
            }
        }
        // Runs one instance as Main does. done ends it.
        static void Loop(TestRegistry registry,Action<ConnectDesktop> inside) {
            using(var desktop=Desktop(registry)) {
                Exception wrong=null;
                ((Forms.Control)Get(desktop,"ui")).BeginInvoke((Action)(()=>{
                    try { inside(desktop); } catch(Exception e) { wrong=e; }
                    // Reconnect has already ended this loop, and once more would end the next one as well.
                    if(!(bool)Get(desktop,"reload")) desktop.ExitThread();
                }));
                Forms.Application.Run(desktop);
                if(wrong!=null) throw new Exception("in a loop",wrong);
            }
        }
        static void Loops() {
            With("loops",(host,registry)=>{
                int core=0;
                TestPage before=null;
                Loop(registry,desktop=>{
                    Press(Row(desktop,"Chats"));
                    Do("hello");
                    Until(()=>Has("{\"re\":1"),"core");
                    Says(new{host="state",working=0,asking=2,loading=false});
                    Until(()=>((string)Row(desktop,"Chats").Content).Contains("2"),"the menu says who waits");
                    core=((Process)Get(Get(host,"core"),"process")).Id;
                    before=Page;
                });
                Expect(Get(host,"frame")==null && before.Closed && !Gone(core),"the window closes with the loop, the core goes on");
                // Between two loops, messages wait.
                Call(Get(host,"core"),"Write","{\"page\":"+Quoted("{\"do\":\"say\",\"text\":"+Quoted("{\"host\":\"state\",\"loading\":false,\"working\":0,\"asking\":3}")+"}")+"}");
                Thread.Sleep(200);
                Expect((int)Get(host,"asking")==2,"nobody there");
                Loop(registry,desktop=>{
                    Expect(((string)Row(desktop,"Chats").Content).Contains("3"),"heard at the start of the next loop");
                    Expect(Get(host,"frame")!=null && Page!=before,"the window is back");
                    Do("hello",null,2);
                    Until(()=>Has("{\"re\":2"),"with the same core");
                    Expect(((Process)Get(Get(host,"core"),"process")).Id==core && Runs("loops")==1,"still the first one");
                    ((ChatFrame)Get(host,"frame")).Close();
                });
                Loop(registry,desktop=>Expect(Get(host,"frame")==null,"a window that was closed stays closed"));
                // A new connection asks nobody and ends no chat. Quitting does both.
                Loop(registry,desktop=>{
                    host.Open();
                    Call(desktop,"WaitForReconnect");
                    Expect(Row(desktop,"Chats").Visibility==Visibility.Visible && Row(desktop,"Chats").IsEnabled,"in the menu without a connection");
                    Press(Row(desktop,"Reconnect"));
                    Expect((bool)Get(desktop,"reload") && !Gone(core),"goes on");
                });
                Loop(registry,desktop=>{
                    bool answer=false;
                    int asked=0;
                    Set(host,"confirm",(Func<string,bool>)(text=>{asked++;return answer;}));
                    Press(Row(desktop,"Quit"));
                    Expect(asked==1 && !(bool)Get(desktop,"stopping") && !Gone(core),"no");
                    answer=true;
                    Press(Row(desktop,"Quit"));
                    Expect(asked==2 && (bool)Get(desktop,"stopping") && Gone(core) && Heard("loops").Last()=="{\"host\":\"quit\"}","yes");
                    Expect(!Row(desktop,"Chats").IsEnabled,"locked while quitting");
                });
            });
        }
        static void Notices() {
            With("notices",(host,registry)=>Loop(registry,desktop=>{
                string title=null,said=null;
                int count=0;
                Action open=null;
                Set(desktop,"notify",(Func<string,string,Action,bool>)((t,text,click)=>{count++;title=t;said=text;open=click;return true;}));
                host.Open();
                // The core sends this before the marker. Returns once the marker is there.
                int mark=100;
                Action<object> says=message=>{ Says(message);int id=++mark;Do("hello",null,id);Until(()=>Has("{\"re\":"+id+","),"marker"); };
                var front=false;
                Set(host,"inFront",(Func<bool>)(()=>front));
                says(new{host="notice",kind="waits",chat="c1",title="Termine"});
                Expect(count==1 && title=="Termine" && said=="Waiting for you","waits");
                says(new{host="notice",kind="done",chat="c1",title="Termine"});
                Expect(count==1,"answers are quiet by default");
                Press(Row(desktop,"Notifications"));
                NotificationMode all=NotificationMode.All;
                ((NotificationPreferences)Get(desktop,"notifications")).Choose(all);
                says(new{host="notice",kind="done",chat="c2",title="Bilder"});
                Expect(count==2 && said=="Answer ready" && title=="Bilder","told if wanted");
                front=true;
                says(new{host="notice",kind="waits",chat="c1",title="Termine"});
                Expect(count==2,"the window is in front");
                front=false;
                ((NotificationPreferences)Get(desktop,"notifications")).Choose(NotificationMode.Muted);
                says(new{host="notice",kind="waits",chat="c1",title="Termine"});
                Expect(count==2,"muted");

                // A click opens the window. The page gets the chat once it has its lists.
                ((ChatFrame)Get(host,"frame")).Close();
                open();
                Expect(Get(host,"frame")!=null && Page.Heard.Count==0,"window first");
                Page.Tell("{\"host\":\"ready\"}");
                Expect(Page.Heard.Single()=="{\"on\":\"show\",\"chat\":\"c2\"}","then the chat");
                open();
                Expect(Page.Heard.Count==2,"at once if it is open");
                Press(Row(desktop,"Chats"));
                Expect(Page.Heard.Count==2,"the menu shows the last one");
            }));
        }
        static void Starts() {
            Func<ChatHost,bool> open=host=>Get(host,"frame")!=null;
            // Connected, never used: by hand, started by Windows, and started once more
            foreach(string state in new[]{"online","offline"}) With("start-"+state,(host,registry)=>Loop(registry,desktop=>{
                Call(desktop,"Launch");
                Expect(!open(host),"first it must be known whether this PC is connected");
                Tell(desktop,new{type=state});
                Expect(open(host),"by hand");
            }));
            With("quiet",(host,registry)=>{
                using(var again=new EventWaitHandle(false,EventResetMode.AutoReset)) {
                    Loop(registry,desktop=>{
                        Set(desktop,"quiet",true);
                        Call(desktop,"Listen",again);
                        Tell(desktop,new{type="online"});
                        Pump(50);
                        Expect(!open(host) && !host.Known,"started by Windows: nothing opens");
                        again.Set();
                        Until(()=>open(host),"started once more");
                        ((ChatFrame)Get(host,"frame")).Close();
                    });
                    again.Set();
                    Loop(registry,desktop=>{ Call(desktop,"Listen",again);Tell(desktop,new{type="online"});Until(()=>open(host),"a start between two loops"); });
                }
            });
            // The installer: an update starts the app like Windows does, an installation by hand opens the chats.
            Expect(Setup.Command(true).Arguments==Autostart.Argument && Setup.Command(false).Arguments=="","quiet after an update");
            // Not connected, never used: the first start leads to a connection. After it, the agents come as before.
            With("new",(host,registry)=>Loop(registry,desktop=>{
                Call(desktop,"Launch");
                Tell(desktop,new{type="welcome"});
                Expect(Get(desktop,"pairing")!=null && !open(host),"connect first");
                Call(desktop,"Launch");
                Expect(Get(desktop,"pairing")!=null && !open(host),"the same with a second start");
                Tell(desktop,new{type="online",notice="paired"});
                Expect(Get(desktop,"pairing")==null && !open(host),"no window on top of the agents");
            }));
            With("newquiet",(host,registry)=>Loop(registry,desktop=>{
                Set(desktop,"quiet",true);
                Tell(desktop,new{type="welcome"});
                Expect(Get(desktop,"pairing")==null && Row(desktop,"Reconnect").Visibility!=Visibility.Visible,"quiet");
                Call(desktop,"Launch");
                Expect(Get(desktop,"pairing")!=null,"started once more: connect");
                ((IDisposable)Get(desktop,"pairing")).Dispose();
            }));
        }
        // The window that connects this PC, for somebody who only wants the chats
        static void Welcome() {
            Func<ConnectDesktop,Window> window=desktop=>(Window)Get(Get(desktop,"pairing"),"win");
            With("without",(host,registry)=>{
                Loop(registry,desktop=>{
                    Tell(desktop,new{type="welcome"});
                    var buttons=((StackPanel)Get(Get(desktop,"pairing"),"body")).Children.OfType<System.Windows.Controls.Button>().ToList();
                    Expect(buttons.Count==2,"a way without a connection");
                    Press(buttons[1]);
                    Expect(Get(desktop,"pairing")==null && Get(host,"frame")!=null && !(bool)Get(desktop,"stopping"),"chats without a connection");
                    Expect(Row(desktop,"Reconnect").Visibility==Visibility.Visible && Row(desktop,"Chats").Visibility==Visibility.Visible,"both ways stay in the menu");
                    Press(Row(desktop,"Reconnect"));
                    window(desktop).Close();
                    Expect(Get(desktop,"pairing")==null && !(bool)Get(desktop,"stopping") && Get(host,"frame")!=null,"closing it leaves the app and the chats");
                    Press(Row(desktop,"Reconnect"));
                    Tell(desktop,new{type="online"});
                    Expect(Get(desktop,"pairing")==null && Row(desktop,"Reconnect").Visibility!=Visibility.Visible,"connected");
                });
                Loop(registry,desktop=>{
                    ((ChatFrame)Get(host,"frame")).Close();
                    Call(desktop,"Launch");
                    Expect(Get(host,"frame")!=null,"from now on every start by hand opens the chats");
                    Tell(desktop,new{type="welcome"});
                    Expect(Get(desktop,"pairing")==null,"without asking for a connection again");
                });
            });
            // Connected once, chats only looked at, then without a connection
            With("seen",(host,registry)=>{
                Loop(registry,desktop=>{
                    Call(desktop,"Launch");
                    Tell(desktop,new{type="online"});
                    ((ChatFrame)Get(host,"frame")).Close();
                    Tell(desktop,new{type="welcome"});
                    Expect(Get(desktop,"pairing")!=null,"the app is still there for the connection");
                    ((IDisposable)Get(desktop,"pairing")).Dispose();
                });
                Loop(registry,desktop=>{
                    host.Open();
                    Says(new{host="state",working=1,asking=0,loading=false});
                    Until(()=>File.Exists(Path.Combine(folder,"seen","chats.used")),"a chat has begun");
                    Says(new{host="state",working=0,asking=0,loading=false});
                    Until(()=>(int)Get(host,"working")==0,"and is done");
                    ((ChatFrame)Get(host,"frame")).Close();
                    Tell(desktop,new{type="welcome"});
                    Expect(Get(desktop,"pairing")==null,"now the chats are enough");
                    Call(desktop,"WaitForReconnect");
                    Press(Row(desktop,"Reconnect"));
                });
                Loop(registry,desktop=>{
                    Tell(desktop,new{type="welcome"});
                    Expect(Get(desktop,"pairing")!=null,"but who asks for a connection gets the window for it");
                    window(desktop).Close();
                    Expect(!(bool)Get(desktop,"stopping"),"and keeps the app without it");
                    Tell(desktop,new{type="welcome"});
                    Expect(Get(desktop,"pairing")==null,"asked once");
                });
            });
            With("never",(host,registry)=>Loop(registry,desktop=>{
                Tell(desktop,new{type="welcome"});
                window(desktop).Close();
                Expect((bool)Get(desktop,"stopping"),"without chats, closing it ends the app as before");
            }));
        }
    }
}
