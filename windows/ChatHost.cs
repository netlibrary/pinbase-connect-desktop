using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // One run of chat/main.mjs. It and everything it started end with this app.
    sealed class ChatCore {
        readonly Process process=new Process();
        readonly Job job=new Job();
        Task writing=Task.FromResult(0);
        // said gets every line, ended comes once. Both on any thread.
        internal ChatCore(ProcessStartInfo start,Action<ChatCore,string> said,Action<ChatCore> ended) {
            start.UseShellExecute=false;start.CreateNoWindow=true;
            start.RedirectStandardInput=start.RedirectStandardOutput=start.RedirectStandardError=true;
            start.StandardOutputEncoding=Encoding.UTF8;
            process.StartInfo=start;
            process.OutputDataReceived+=(s,e)=>{ if(e.Data!=null) said(this,e.Data); };
            process.ErrorDataReceived+=(s,e)=>{};
            process.EnableRaisingEvents=true;
            process.Exited+=(s,e)=>ended(this);
            try {
                process.Start();
                // Before it can have started anything itself
                job.Add(process.Handle);
            } catch { Drop();throw; }
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            // Some code pages make .NET send a byte order mark first. This way it gets a line of its own.
            if(process.StandardInput.Encoding.GetPreamble().Length>0) Write("");
        }
        // In order, and never in the way of the window
        internal void Write(string line) {
            var bytes=Encoding.UTF8.GetBytes(line+"\n");
            writing=writing.ContinueWith(before=>{
                try { process.StandardInput.BaseStream.Write(bytes,0,bytes.Length);process.StandardInput.BaseStream.Flush(); }
                catch(IOException) {} catch(ObjectDisposedException) {}
            },TaskScheduler.Default);
        }
        // It saves every chat as stopped, stops the agents and ends.
        internal void End(int milliseconds) {
            Write("{\"host\":\"quit\"}");
            process.WaitForExit(milliseconds);
            Drop();
        }
        internal void Drop() { job.Dispose();process.Dispose(); }
    }

    // Owns the window of the chats, the core behind it and the job of that core. It outlives the connection to Pinbase:
    // ConnectDesktop comes and goes with every loop of the window thread, see Enter and Leave.
    // The messages are listed in README.md.
    sealed class ChatHost:IDisposable {
        // Set by a second start. The running app opens the chats then.
        internal const string OpenSignal=@"Local\Pinbase.ConnectDesktop.Chats";
        const int LineLimit=1024*1024,WordLimit=2000;
        const string Down="{\"on\":\"down\"}";
        static readonly TimeSpan CrashSpan=TimeSpan.FromMinutes(5);
        internal delegate void Notice(string title,string text,bool answer,Action open);

        internal readonly Func<string,string,string> T;
        readonly Icon icon;
        readonly string root,modules,node,starter;
        readonly JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=64*1024*1024};
        // Work for the window thread. Between two loops it waits here.
        readonly ConcurrentQueue<Action> steps=new ConcurrentQueue<Action>();
        volatile Control ui;
        Notice notify;
        Action<int> waits;

        ChatFrame frame;
        IChatPage page;
        // The page has its lists. A chat it is to show waits for that.
        bool ready;
        string wanted;
        bool reopen,picking,ended,known;
        double zoom=1;
        ChatCore core;
        int working,asking;
        // The local AI is still being downloaded.
        bool loading;
        // The core ended this often in a short time. Only the user starts it again.
        bool down;
        readonly List<DateTime> crashes=new List<DateTime>();
        // The same for the page
        readonly List<DateTime> pageCrashes=new List<DateTime>();
        // Without a window and without work, the core ends as well.
        System.Windows.Forms.Timer rest;
        int restAfter=10*60*1000,fileWait=10*1000,endWait=8*1000;
        readonly Dictionary<int,Action<Row>> files=new Dictionary<int,Action<Row>>();
        int lastFile;
        Process console;
        string signing;

        // What reaches the user or Windows
        Func<ChatHost,ChatFrame,IChatPage> makePage=ChatPage.Create;
        Action<string> browse=url=>Process.Start(url).Dispose();
        Func<string,bool> confirm;
        Func<Image> pasted=Clipboard.GetImage;
        Func<bool> inFront;
        Func<IWin32Window,string> pickFolder;
        Func<IWin32Window,string[]> pickFiles;

        // root: folder of the app data. modules: folder with chat\main.mjs. starter: this program, which runs agents with --run
        internal ChatHost(Func<string,string,string> translate,Icon icon,string root,string modules,string node,string starter) {
            T=translate;this.icon=icon;this.root=root;this.modules=modules;this.node=node;this.starter=starter;
            confirm=text=>MessageBox.Show(text,"Pinbase Desktop",MessageBoxButtons.YesNo)==DialogResult.Yes;
            inFront=()=>frame!=null && Native.GetForegroundWindow()==frame.Handle;
            pickFolder=owner=>FolderPicker.Pick(owner.Handle,T("Ordner wählen","Choose folder"));
            pickFiles=owner=>{
                using(var dialog=new OpenFileDialog {Multiselect=true,RestoreDirectory=true,Title=T("Datei anhängen","Attach file")})
                    return dialog.ShowDialog(owner)==DialogResult.OK ? dialog.FileNames : new string[0];
            };
            known=File.Exists(KnownFile);
        }
        string KnownFile { get { return Path.Combine(root,"chats.used"); } }
        string PlaceFile { get { return Path.Combine(root,"window.txt"); } }
        internal string WebData { get { return Path.Combine(root,"webview2"); } }
        // Somebody works with the chats, now or before. Having seen the window once is not enough.
        internal bool Known { get { return known || frame!=null; } }
        // The user has begun a chat or wants to go without a connection.
        internal void Use() {
            if(known) return;
            known=true;
            try { File.WriteAllText(KnownFile,""); } catch(IOException) {} catch(UnauthorizedAccessException) {}
        }

        // ---- The window thread

        // The end of a loop closes all windows of WinForms without a word and takes the handle of hidden controls.
        // So this window closes before that by itself and comes back with the next loop.
        internal void Enter(Notice notify,Action<int> waits) {
            this.notify=notify;this.waits=waits;
            var control=new Control();
            control.CreateControl();
            ui=control;
            rest=new System.Windows.Forms.Timer {Interval=restAfter};
            rest.Tick+=(s,e)=>EndCore();
            ended=false;
            waits(asking);
            Rest();
            Run();
            if(reopen) Open();
        }
        internal void Leave() {
            if(ui==null) return;
            reopen=frame!=null;
            CloseWindow();
            rest.Dispose();
            var control=ui;
            ui=null;
            control.Dispose();
        }
        internal void Later(Action step) {
            steps.Enqueue(step);
            var control=ui;
            try { if(control!=null) control.BeginInvoke((Action)Run); }
            catch(InvalidOperationException) { /* This loop is over. The step waits for the next one. */ }
        }
        void Run() {
            Action step;
            while(ui!=null && steps.TryDequeue(out step)) step();
        }

        // ---- The window

        // chat: the one to show, or null for the last one
        internal void Open(string chat=null) {
            if(ended || ui==null) return;
            if(chat!=null) wanted=chat;
            if(frame==null) {
                reopen=false;
                // A new window tries again.
                down=false;crashes.Clear();pageCrashes.Clear();
                frame=ChatFrame.Create(icon,ReadPlace());
                frame.FormClosing+=(s,e)=>SavePlace();
                frame.FormClosed+=(s,e)=>Closed();
                frame.Activated+=(s,e)=>{
                    // Something can have been installed since then.
                    Send(new {host="path",value=Agents.SearchPath()});
                    if(page!=null) page.Focus();
                };
                ShowPage(makePage(this,frame));
                Rest();
            }
            frame.Front();
            SavePlace();
            Show();
        }
        void ShowPage(IChatPage next) {
            ready=false;
            page=next;
            page.Said+=Said;
            page.Zoom(zoom);
        }
        internal void Reload() {
            if(frame==null) return;
            page.Close();
            ShowPage(makePage(this,frame));
            page.Focus();
        }
        // The page or its browser has crashed or hangs.
        internal void Crashed() {
            if(!TooOften(pageCrashes)) { Reload();return; }
            pageCrashes.Clear();
            Missing();
        }
        static bool TooOften(List<DateTime> crashes) {
            var now=DateTime.UtcNow;
            crashes.RemoveAll(at=>now-at>CrashSpan);
            crashes.Add(now);
            return crashes.Count>=3;
        }
        internal void Missing() {
            if(frame==null) return;
            page.Close();
            ShowPage(ChatPage.Note(this,frame));
        }
        void Show() {
            if(!ready || wanted==null || page==null) return;
            page.Say(json.Serialize(new {on="show",chat=wanted}));
            wanted=null;
        }
        void Closed() {
            page.Close();
            page=null;frame=null;ready=false;
            Rest();
        }
        void CloseWindow() {
            if(frame==null) return;
            var last=frame;
            last.Close();
            last.Dispose();
        }
        // Place of the window and size of the page
        string ReadPlace() {
            string line;
            try { line=File.ReadAllText(PlaceFile); } catch(IOException) { return null; } catch(UnauthorizedAccessException) { return null; }
            int end=line.LastIndexOf(',');
            double value;
            if(end<0) return null;
            if(double.TryParse(line.Substring(end+1),NumberStyles.Float,CultureInfo.InvariantCulture,out value)) SetZoom(value);
            return line.Substring(0,end);
        }
        void SavePlace() {
            try { File.WriteAllText(PlaceFile,frame.Place()+","+zoom.ToString(CultureInfo.InvariantCulture)); }
            catch(IOException) {} catch(UnauthorizedAccessException) {}
        }
        void SetZoom(double value) { if(value>=0.5 && value<=2) zoom=value; }

        // ---- The core

        // It starts with the first line of a page.
        bool Running() {
            if(core!=null) return true;
            if(down || ended) return false;
            try {
                var start=new ProcessStartInfo(node,"main.mjs --root \""+Path.Combine(root,"chats")+"\" --lang "+T("de","en")+" --starter \""+starter+"\"") {
                    WorkingDirectory=Path.Combine(modules,"chat")};
                start.EnvironmentVariables["PATH"]=Agents.SearchPath();
                core=new ChatCore(start,Read,which=>Later(()=>Lost(which)));
                return true;
            } catch(Win32Exception) {
                Later(()=>Lost(null));
                return false;
            }
        }
        // On another thread. Files are large, so they are taken apart here and not in the way of the window.
        void Read(ChatCore from,string line) {
            var file=Starts(line,"{\"host\":\"file\"") ? (Row)new JavaScriptSerializer {MaxJsonLength=json.MaxJsonLength}.DeserializeObject(line) : null;
            Later(()=>{
                if(from!=core) return;
                if(file!=null) Answer((int)file["id"],file);
                else Heard(line);
            });
        }
        void Send(object message) { if(core!=null) core.Write(json.Serialize(message)); }
        // It ended by itself. The page asks for everything again, and that starts a new one.
        void Lost(ChatCore which) {
            if(which!=core) return;
            if(core!=null) core.Drop();
            Forget();
            if(page==null) return;
            down=TooOften(crashes);
            page.Say(down ? Down : "{\"on\":\"core\"}");
        }
        void Forget() {
            core=null;ready=false;
            foreach(int id in files.Keys.ToArray()) Answer(id,null);
            Count(0,0,false);
        }
        void EndCore() {
            if(core==null) return;
            var last=core;
            Forget();
            last.End(endWait);
        }
        void Count(int working,int asking,bool loading) {
            this.working=working;this.asking=asking;this.loading=loading;
            if(ui==null) return;
            waits(asking);
            Rest();
        }
        void Rest() {
            rest.Stop();
            if(core!=null && frame==null && working+asking==0 && !loading) rest.Start();
        }
        // Asks if a chat still works or waits, or if the local AI is being downloaded.
        internal bool MayEnd() {
            int open=working+asking;
            if(open==0) return !loading || confirm(T("Die lokale KI wird noch geladen. Trotzdem beenden?","The local AI is still downloading. Quit anyway?"));
            return confirm(open==1 ? T("1 Chat ist noch nicht fertig. Trotzdem beenden?","1 chat is not finished. Quit anyway?") :
                string.Format(T("{0} Chats sind noch nicht fertig. Trotzdem beenden?","{0} chats are not finished. Quit anyway?"),open));
        }
        // Ends the agents as well, so that an update can replace this program.
        internal void End() {
            ended=true;
            CloseWindow();
            // A sign-in that is open belongs to the user and goes on.
            if(console!=null) console.Dispose();
            console=null;signing=null;
            EndCore();
        }
        public void Dispose() { End();Leave(); }

        // ---- Messages

        static bool Starts(string line,string with) { return line.StartsWith(with,StringComparison.Ordinal); }
        static string Word(Row m,string key) {
            object value;
            return m.TryGetValue(key,out value) ? value as string : null;
        }
        // From the page. Nothing in here is trusted.
        void Said(string text) {
            if(text.Length>LineLimit || Encoding.UTF8.GetByteCount(text)>LineLimit) return;
            // Wrapped as text, so that no line break or field in it can pass for a message of this program
            if(Starts(text,"{\"id\":")) {
                if(Running()) Send(new {page=text});
                else if(down) page.Say(Down);
            }
            else if(Starts(text,"{\"host\":\"")) {
                Row m;
                try { m=json.DeserializeObject(text) as Row; } catch(Exception) { return; }
                if(m!=null) Asked(m);
            }
        }
        void Asked(Row m) {
            string kind=Word(m,"kind"),of=Word(m,"for");
            object value;
            switch(Word(m,"host")) {
                case "pick":
                    if(kind=="folder") Picked(m,kind,null,()=>new[]{pickFolder(frame)});
                    else if(kind=="files") Picked(m,kind,of,()=>pickFiles(frame));
                    break;
                case "paste": Picked(m,"files",of,()=>new[]{SavePasted()});break;
                case "url":
                    string link=Word(m,"url");
                    Uri url;
                    if(link!=null && link.Length<=WordLimit && Uri.TryCreate(link,UriKind.Absolute,out url) && (url.Scheme=="https" || url.Scheme=="http")) Browse(url.AbsoluteUri);
                    break;
                case "zoom":
                    if(!m.TryGetValue("value",out value) || !(value is int || value is decimal || value is double)) break;
                    SetZoom(Convert.ToDouble(value));
                    page.Zoom(zoom);
                    break;
                case "ready": ready=true;Show();break;
                case "retry":
                    if(!down) break;
                    down=false;crashes.Clear();
                    page.Say("{\"on\":\"core\"}");
                    break;
            }
        }
        // The choice goes to the core only. It answers the page.
        void Picked(Row m,string kind,string of,Func<string[]> choose) {
            object id;
            if(!m.TryGetValue("id",out id) || !(id is int) || of!=null && of.Length>WordLimit) return;
            var paths=new string[0];
            if(!picking) {
                picking=true;
                try { paths=choose().Where(path=>path!=null).ToArray(); }
                catch(ExternalException) { /* Windows could not open the dialog or the clipboard. */ }
                finally { picking=false; }
            }
            Send(new {host="picked",id=id,kind=kind,@for=of,paths=paths});
        }
        // Only an image, never text. The core moves the file to its chat.
        string SavePasted() {
            using(var image=pasted()) {
                if(image==null) return null;
                string folder=Path.Combine(root,"chats",".paste"),name=T("Bild","Image"),file=Path.Combine(folder,name+".png");
                for(int n=2;File.Exists(file);n++) file=Path.Combine(folder,name+" "+n+".png");
                try {
                    Directory.CreateDirectory(folder);
                    image.Save(file,ImageFormat.Png);
                    return file;
                } catch(IOException) { return null; } catch(UnauthorizedAccessException) { return null; }
            }
        }
        internal void Browse(string url) { try { browse(url); } catch(Win32Exception) { /* No default browser */ } }

        // From the core. Only the first key tells whether a line is meant for this program.
        void Heard(string line) {
            if(!Starts(line,"{\"host\":\"")) {
                if(page!=null) page.Say(line);
                return;
            }
            var m=(Row)json.DeserializeObject(line);
            string chat=Word(m,"chat"),agent=Word(m,"agent");
            switch(Word(m,"host")) {
                case "state":
                    Count((int)m["working"],(int)m["asking"],(bool)m["loading"]);
                    if(working>0) Use();
                    break;
                case "notice":
                    if(inFront()) break;
                    bool answer=Word(m,"kind")=="done";
                    notify(Word(m,"title"),answer ? T("Antwort fertig","Answer ready") : T("Wartet auf dich","Waiting for you"),answer,()=>Open(chat));
                    break;
                case "console":
                    // Two sign-ins at the same time get in each other's way.
                    if(signing!=agent || !m.ContainsKey("exe")) CloseConsole();
                    else DropConsole();
                    if(m.ContainsKey("exe")) SignIn(agent,Word(m,"exe"),((IEnumerable)m["args"]).Cast<string>().ToArray());
                    break;
            }
        }

        // ---- Sign-in in a console window of the agent itself

        void SignIn(string agent,string exe,string[] args) {
            signing=agent;
            try { console=WithoutKeys(()=>Agents.OpenConsole(exe,args)); }
            catch(InvalidOperationException) { SignedIn();return; } catch(Win32Exception) { SignedIn();return; }
            var mine=console;
            mine.EnableRaisingEvents=true;
            mine.Exited+=(s,e)=>Later(()=>{ if(console==mine) CloseConsole(); });
        }
        // Signing in is about the account. A key of this PC would only be in the way, and Codex has no business with it.
        static Process WithoutKeys(Func<Process> start) {
            var keys=new[]{"ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN"}.ToDictionary(k=>k,k=>Environment.GetEnvironmentVariable(k));
            foreach(string name in keys.Keys) Environment.SetEnvironmentVariable(name,null);
            try { return start(); }
            finally { foreach(var key in keys) Environment.SetEnvironmentVariable(key.Key,key.Value); }
        }
        void SignedIn() {
            string agent=signing;
            signing=null;
            if(agent!=null) Send(new {host="consoleEnd",agent=agent});
        }
        void DropConsole() {
            if(console==null) return;
            try { if(!console.HasExited) console.Kill(); } catch(InvalidOperationException) {} catch(Win32Exception) {}
            console.Dispose();
            console=null;
        }
        void CloseConsole() { DropConsole();SignedIn(); }

        // ---- Files of drawings, which only the core may read

        // path: part of the address after the host. The answer is null if there is none in time.
        internal void Fetch(string path,Action<Row> answer) {
            if(!Running()) { answer(null);return; }
            int id=++lastFile;
            files[id]=answer;
            Send(new {host="file",id=id,path=path});
            Task.Delay(fileWait).ContinueWith(t=>Later(()=>Answer(id,null)));
        }
        void Answer(int id,Row m) {
            Action<Row> answer;
            if(!files.TryGetValue(id,out answer)) return;
            files.Remove(id);
            answer(m);
        }

        // ---- The program files

        // Everything below chat/ and local-agent/ is built in. The core runs from files, the page stays inside.
        internal static void Unpack(string folder) {
            var exe=Assembly.GetExecutingAssembly();
            foreach(string name in exe.GetManifestResourceNames().Where(n=>Starts(n,"local-agent/") || Starts(n,"chat/") && !Starts(n,"chat/ui/"))) {
                string file=Path.Combine(folder,name.Replace('/','\\'));
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                using(var source=exe.GetManifestResourceStream(name)) using(var output=File.Create(file)) source.CopyTo(output);
            }
        }
        internal static bool Check() {
            var names=Assembly.GetExecutingAssembly().GetManifestResourceNames();
            return ChatPage.Problem()!=Lack.Program && new[]{"chat/main.mjs","chat/ui/index.html","chat/ui/site.json"}.All(names.Contains) && FolderPicker.Check();
        }
    }
}
