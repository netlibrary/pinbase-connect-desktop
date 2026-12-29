using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Pinbase {
    // A registry of its own in a temporary file. The one of the user is never touched.
    sealed class TestRegistry:IDisposable {
        [DllImport("advapi32.dll",CharSet=CharSet.Unicode)]
        static extern int RegLoadAppKey(string file,out SafeRegistryHandle key,int access,int options,int reserved);
        readonly string folder=Path.Combine(Path.GetTempPath(),"Pinbase-Registry-"+Guid.NewGuid().ToString("N"));
        internal readonly RegistryKey Root;
        internal TestRegistry() {
            Directory.CreateDirectory(folder);
            SafeRegistryHandle key;
            int code=RegLoadAppKey(Path.Combine(folder,"user.dat"),out key,0xF003F,0,0);
            if(code!=0) throw new Win32Exception(code);
            Root=RegistryKey.FromHandle(key);
        }
        public void Dispose() {
            Root.Dispose();
            // Windows writes the file for a moment after the last key is closed.
            for(int i=0;i<50;i++) {
                try { Directory.Delete(folder,true); return; }
                catch(IOException) { System.Threading.Thread.Sleep(20); }
                catch(UnauthorizedAccessException) { System.Threading.Thread.Sleep(20); }
            }
        }
    }

    static class AutostartTests {
        const BindingFlags Any=BindingFlags.Instance|BindingFlags.Static|BindingFlags.NonPublic|BindingFlags.Public;
        const string Program=@"C:\Test ü\Pinbase Agent Connector.exe",Command="\""+Program+"\" --autostart";
        const string Run=@"Software\Microsoft\Windows\CurrentVersion\Run";
        const string Switch=@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
        const string Own=@"Software\Pinbase\Agent Connector";

        static void Expect(bool ok,string message) { if(!ok) throw new Exception(message); }
        internal static object Create(Assembly app,RegistryKey user) {
            return Activator.CreateInstance(app.GetType("Pinbase.Autostart",true),Any,null,new object[]{user,Program},null);
        }
        static object Value(RegistryKey user,string key,string name) {
            using(var place=user.OpenSubKey(key)) return place==null ? null : place.GetValue(name);
        }
        static void Write(RegistryKey user,string key,string name,object value) {
            using(var place=user.CreateSubKey(key)) place.SetValue(name,value);
        }
        static object Get(object target,string name) { return target.GetType().GetProperty(name,Any).GetValue(target,null); }
        static object Call(object target,string name,params object[] args) { return target.GetType().GetMethod(name,Any).Invoke(target,args); }

        internal static void Check(Assembly app,Func<object,IDisposable> open,Action<object,object> send) {
            using(var registry=new TestRegistry()) {
                var user=registry.Root;
                var autostart=Create(app,user);
                Func<string,bool> is_=name=>(bool)Get(autostart,name);
                Call(autostart,"Clear");
                Expect(!is_("On") && !is_("Blocked") && is_("Open") && user.GetSubKeyNames().Length==0,"a new user has nothing, and looking changes nothing");
                Write(user,Run,"Other","x");
                Call(autostart,"Set",true);
                Expect(is_("On") && !is_("Open") && (string)Value(user,Run,"Pinbase Desktop")==Command,"on");
                foreach(byte first in new byte[]{2,6}) {
                    Write(user,Switch,"Pinbase Desktop",new byte[]{first,0,0,0,0,0,0,0,0,0,0,0});
                    Expect(is_("On") && !is_("Blocked"),"on in Windows");
                }
                foreach(byte first in new byte[]{3,7}) {
                    Write(user,Switch,"Pinbase Desktop",new byte[]{first,0,0,0,1,2,3,4,5,6,7,8});
                    Expect(!is_("On") && is_("Blocked"),"off in Windows");
                }
                Call(autostart,"Set",true);
                Expect(!is_("On") && ((byte[])Value(user,Switch,"Pinbase Desktop"))[0]==7,"the switch of Windows stays off");
                Call(autostart,"Set",false);
                Expect(Value(user,Run,"Pinbase Desktop")==null && !is_("Open"),"no question after it was turned off in Windows");
                Call(autostart,"Set",true);
                Call(autostart,"Asked");
                Call(autostart,"Clear");
                Expect(Value(user,Run,"Pinbase Desktop")==null && Value(user,Own,"AutostartAsked")==null &&
                    (string)Value(user,Run,"Other")=="x" && Value(user,Switch,"Pinbase Desktop")!=null,"uninstalling takes only the own entry");
                using(var place=user.OpenSubKey(Switch,true)) place.DeleteValue("Pinbase Desktop");

                Func<object,string,object> field=(target,name)=>target.GetType().GetField(name,Any).GetValue(target);
                Action<Button> press=button=>button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                // The question: once after the connection stands, "no" by default, and the menu can change it later.
                foreach(string way in new[]{"yes","no","close"}) {
                    Call(autostart,"Clear");
                    using(var desktop=open(autostart)) {
                        Expect(field(desktop,"autostartQuestion")==null && is_("Open"),"no question without a connection");
                        send(desktop,new {type="offline"});
                        Expect(field(desktop,"autostartQuestion")==null,"no question while offline");
                        send(desktop,new {type="online"});
                        var question=field(desktop,"autostartQuestion");
                        Expect(question!=null && !is_("On") && !is_("Open"),"asks, and nothing is on yet");
                        var win=(Window)field(question,"win");
                        Expect(!win.IsVisible && !((Button)field(question,"yes")).IsDefault,"hidden in this test, Enter does not turn it on");
                        send(desktop,new {type="online"});
                        Expect(field(desktop,"autostartQuestion")==question,"one question");
                        if(way=="close") win.Close(); else press((Button)field(question,way));
                        Expect(is_("On")==(way=="yes") && field(desktop,"autostartQuestion")==null,"answer: "+way);
                        send(desktop,new {type="online"});
                        Expect(field(desktop,"autostartQuestion")==null,"never again");
                        var menu=(Window)field(field(desktop,"menu"),"window");
                        var row=(Button)menu.FindName("Autostart");
                        bool on=is_("On");
                        for(int i=0;i<2;i++) {
                            press(row);
                            string says=System.Windows.Automation.AutomationProperties.GetName(row);
                            Expect(is_("On")==(on=!on) && (says.EndsWith(": an") || says.EndsWith(": on"))==on && (row.CommandParameter!=null)==on,"menu");
                        }
                    }
                    using(var again=open(autostart)) {
                        send(again,new {type="online"});
                        Expect(field(again,"autostartQuestion")==null,"not after a restart");
                    }
                }
                // Quitting is no answer to it, and it does not come back at every start.
                Call(autostart,"Clear");
                using(var desktop=open(autostart)) send(desktop,new {type="online"});
                Expect(!is_("On") && !is_("Open"),"quitting leaves it off");

                // Started by Windows, no window opens on its own.
                Call(autostart,"Clear");
                using(var desktop=open(autostart)) {
                    desktop.GetType().GetField("quiet",Any).SetValue(desktop,true);
                    send(desktop,new {type="welcome"});
                    Expect(field(desktop,"pairing")==null && (string)field(desktop,"held")=="welcome","the welcome window waits");
                    send(desktop,new {type="online"});
                    Expect(field(desktop,"held")==null,"nothing left to show");
                }
            }
            Console.WriteLine("Start with Windows: question, menu and Windows switch passed.");
        }

        // An installed Node.js 22 or later comes first, then the included one.
        internal static void CheckNode(Type desktop,string node) {
            var find=desktop.GetMethod("FindNode",Any);
            Func<string[],string> first=paths=>(string)find.Invoke(null,new object[]{paths});
            string old=Path.Combine(Environment.SystemDirectory,"cmd.exe"),missing=Path.Combine(Path.GetTempPath(),Guid.NewGuid().ToString("N")+".exe");
            Expect(first(new[]{missing,old})==null,"neither missing nor too old");
            Expect(first(new[]{missing,node})==node && first(new[]{old,node})==node && first(new[]{node,missing})==node,"takes the first that fits");
        }
    }
}
