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

        // Runs in a process of its own: takes the place of the app.
        internal static void Shell(string[] args) {
            var job=Activator.CreateInstance(Assembly.LoadFrom(args[0]).GetType("Pinbase.Job",true),true);
            using(var worker=Process.Start(new ProcessStartInfo(args[1],"\""+args[2]+"\" \""+args[3]+"\" 2") {UseShellExecute=false,CreateNoWindow=true})) {
                job.GetType().GetMethod("Add",Any).Invoke(job,new object[]{worker});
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
            } finally {
                foreach(var process in family) {
                    if(!process.HasExited) process.Kill();
                    process.Dispose();
                }
                Directory.Delete(folder,true);
            }
            Console.WriteLine("A killed app leaves no process behind.");
        }
    }
}
