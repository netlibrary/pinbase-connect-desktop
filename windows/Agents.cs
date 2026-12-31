using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // One of the two apps that can take tasks, and what the worker found out about it on this PC.
    sealed class Agent {
        public readonly string Tool,Name,Account,Maker;
        readonly string guideDe,guideEn;
        // checking, missing, login, old, failed or ready
        public string State="checking";
        // Tasks from Pinbase wait for it.
        public bool Waiting;
        string exe;
        string[] args;
        internal Agent(string tool,string name,string account,string maker,string de,string en) {
            Tool=tool;Name=name;Account=account;Maker=maker;guideDe=de;guideEn=en;
        }
        internal bool Ready { get { return State=="ready"; } }
        // It cannot take a task before the user installs something.
        internal bool Unusable { get { return State=="missing" || State=="old"; } }
        internal bool CanSignIn { get { return exe!=null; } }
        internal void OpenGuide(Func<string,string,string> T) { Process.Start(T(guideDe,guideEn)); }
        internal void Read(Row item) {
            var state=item["state"] as string;
            // A check that runs again does not hide the last result.
            if(state!="checking" || State=="failed") State=state;
            object value;
            Waiting=item.TryGetValue("waiting",out value) && value is bool && (bool)value;
            var login=item.TryGetValue("login",out value) ? value as Row : null;
            if(login==null) return;
            exe=login["exe"] as string;
            args=((IEnumerable)login["args"]).Cast<string>().ToArray();
        }
        internal Process SignIn() { return Agents.OpenConsole(exe,args); }
    }

    sealed class Agents {
        readonly Agent[] known={
            new Agent("codex","Codex","Codex","OpenAI","https://learn.chatgpt.com/docs/codex/cli","https://learn.chatgpt.com/docs/codex/cli"),
            new Agent("claude","Claude Code","Claude","Anthropic","https://code.claude.com/docs/de/setup","https://code.claude.com/docs/en/setup")
        };
        // The ones the worker has reported so far
        public List<Agent> Items=new List<Agent>();
        internal Agent Of(string tool) { return Items.FirstOrDefault(a=>a.Tool==tool); }
        internal void Read(IEnumerable items) {
            var rows=items.Cast<Row>().ToList();
            Items=known.Where(a=>rows.Any(r=>r["tool"] as string==a.Tool)).ToList();
            foreach(var agent in Items) agent.Read(rows.First(r=>r["tool"] as string==agent.Tool));
        }
        // Opens the sign-in of an app in a console window of its own. Pinbase reads nothing from it.
        internal static Process OpenConsole(string exe,string[] args) {
            if(exe==null || !Path.IsPathRooted(exe) || args.Any(a=>a.Any(c=>!Char.IsLetterOrDigit(c) && c!='-' && c!='_'))) throw new InvalidOperationException();
            var start=new ProcessStartInfo(exe,string.Join(" ",args)) {UseShellExecute=false,
                WorkingDirectory=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)};
            start.EnvironmentVariables["PATH"]=SearchPath();
            return Process.Start(start);
        }
        internal static string And(Func<string,string,string> T,IEnumerable<string> names) { return string.Join(T(" und "," and "),names); }

        // Windows gives a running app no new PATH. Folders of an installation since then stand only in the settings.
        internal static string SearchPath() {
            return Join(Environment.GetEnvironmentVariable("Path",EnvironmentVariableTarget.Machine),
                Environment.GetEnvironmentVariable("Path",EnvironmentVariableTarget.User),Environment.GetEnvironmentVariable("Path"));
        }
        internal static string Join(params string[] paths) {
            return string.Join(";",paths.Where(p=>p!=null).SelectMany(p=>p.Split(';')).Select(p=>p.Trim()).Where(p=>p!="")
                .Distinct(StringComparer.OrdinalIgnoreCase));
        }
    }
}
