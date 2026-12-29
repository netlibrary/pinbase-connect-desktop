using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;

namespace Pinbase {
    // The worker and everything it started end together with the app, also when the app is killed.
    static class JobTests {
        const BindingFlags Any=BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public;
        // Stands in for the worker: a child, a child of that one, and one that wants to go on alone.
        const string Worker="const {spawn}=require('child_process');const [,own,folder,depth]=process.argv;"+
            "require('fs').writeFileSync(folder+'/'+process.pid,'');setInterval(()=>{},1000);"+
            "if(depth>0)for(const detached of [false,true])spawn(process.execPath,[own,folder,String(depth-1)],{detached,stdio:'ignore',windowsHide:true}).unref()";

        // Stands in for Claude Code: starts a command in the background whose parent is gone at once. Ends with 7 after a line.
        // With code page 65001, .NET sends a byte order mark ahead of it. trim() removes it.
        const string Agent="const {spawnSync}=require('child_process');const fs=require('fs');const [,own,file,...rest]=process.argv;"+
            "if(rest[0]==='late'){fs.writeFileSync(file,String(process.pid));setInterval(()=>{},1000)}"+
            "else if(rest[0]==='shell')require('child_process').spawn(process.execPath,[own,file,'late'],{detached:true,stdio:'ignore',windowsHide:true}).unref();"+
            "else{spawnSync(process.execPath,[own,file,'shell'],{windowsHide:true});"+
            "let said='';process.stdin.on('data',d=>{said+=d;if(!said.includes('\\n'))return;process.stdout.write(JSON.stringify([rest,said.trim()]));process.exitCode=7;process.stdin.destroy()})}";
        static void Starter(string app,string node,string folder,bool kill) {
            string script=Path.Combine(folder,"agent ü.cjs"),file=Path.Combine(folder,"late"+kill);
            File.WriteAllText(script,Agent);
            using(var run=Process.Start(new ProcessStartInfo(app,"--run \""+node+"\" \""+script+"\" \""+file+"\" \"a b\" \"{\\\"c\\\":1}\" ü") {UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,StandardOutputEncoding=System.Text.Encoding.UTF8})) {
                try {
                    for(int i=0;i<300 && !(File.Exists(file) && new FileInfo(file).Length>0);i++) System.Threading.Thread.Sleep(50);
                    using(var late=Process.GetProcessById(int.Parse(File.ReadAllText(file)))) {
                        if(late.HasExited || run.HasExited) throw new Exception("the command runs in the background");
                        if(kill) run.Kill(); else run.StandardInput.WriteLine("hello");
                        if(!late.WaitForExit(5000)) { late.Kill(); throw new Exception("a command outlived its run"); }
                    }
                    string said=run.StandardOutput.ReadToEnd();
                    if(!run.WaitForExit(5000)) throw new Exception("the run ends");
                    if(!kill && (run.ExitCode!=7 || said!="[[\"a b\",\"{\\\"c\\\":1}\",\"ü\"],\"hello\"]")) throw new Exception("arguments, streams and exit code: "+run.ExitCode+" "+said);
                } finally { if(!run.HasExited) run.Kill(); }
            }
        }

        // Runs in a process of its own: takes the place of the app.
        internal static void Shell(string[] args) {
            var job=Activator.CreateInstance(Assembly.LoadFrom(args[0]).GetType("Pinbase.Job",true),true);
            using(var worker=Process.Start(new ProcessStartInfo(args[1],"\""+args[2]+"\" \""+args[3]+"\" 2") {UseShellExecute=false,CreateNoWindow=true})) {
                job.GetType().GetMethod("Add",Any).Invoke(job,new object[]{worker.Handle});
                System.Threading.Thread.Sleep(60000);
                GC.KeepAlive(job);
            }
        }
        internal static void Check(string app,string node) {
            string folder=Path.Combine(Path.GetTempPath(),"Pinbase-Job-"+Guid.NewGuid().ToString("N"));
            string script=Path.Combine(folder,"worker.cjs"),pids=Path.Combine(folder,"pids");
            Directory.CreateDirectory(pids);
            File.WriteAllText(script,Worker);
            var family=new List<Process>();
            try {
                using(var shell=Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location,string.Join(" ",new[]{app,node,script,pids}.Select(a=>"\""+a+"\""))) {UseShellExecute=false,CreateNoWindow=true})) {
                    try {
                        // One worker, two children, four grandchildren
                        for(int i=0;i<300 && Directory.GetFiles(pids).Length<7;i++) System.Threading.Thread.Sleep(50);
                        family=Directory.GetFiles(pids).Select(id=>Process.GetProcessById(int.Parse(Path.GetFileName(id)))).ToList();
                        if(family.Count!=7 || family.Any(p=>p.HasExited)) throw new Exception("seven processes run");
                    } finally { shell.Kill(); }
                }
                foreach(var process in family) if(!process.WaitForExit(5000)) throw new Exception("a process outlived the app");
                foreach(bool kill in new[]{true,false}) Starter(app,node,folder,kill);
            } finally {
                foreach(var process in family) {
                    if(!process.HasExited) process.Kill();
                    process.Dispose();
                }
                Directory.Delete(folder,true);
            }
            Console.WriteLine("A killed app leaves no process behind, and neither does a run.");
        }
    }
}
