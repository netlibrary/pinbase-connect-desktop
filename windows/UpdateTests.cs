using System;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;

namespace Pinbase {
    static class UpdateTests {
        static void Expect(bool condition,string label) {
            if(!condition) throw new Exception(label);
        }
        static string Hash(byte[] bytes) {
            using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
        }
        static string Manifest(string version,string hash) {
            return "{\"version\":\""+version+"\",\"sha256\":\""+hash+"\"}";
        }
        static void Reject(Action action) {
            try { action(); } catch(InvalidDataException) { return; }
            throw new Exception("Staging should have failed");
        }
        static void Main(string[] args) {
            if(args.Length==2 && args[0]=="--published") {
                var published=ConnectorUpdate.Latest().GetAwaiter().GetResult();
                Expect(published!=null && published.Version.ToString(3)==args[1],"published version");
                var target=Path.Combine(Path.GetTempPath(),"Pinbase-Download-"+Guid.NewGuid().ToString("N"));
                try {
                    using(var package=published.Fetch(target).GetAwaiter().GetResult())
                        Console.WriteLine("Verified published installer "+published.Version+" ("+package.Lock.Length+" bytes).");
                } finally {
                    ConnectorUpdate.Cleanup(target);
                    if(Directory.Exists(target)) Directory.Delete(target);
                }
                return;
            }
            var installed=new Version("1.5.2.0");
            var bytes=File.ReadAllBytes(args[0]);
            var version=AssemblyName.GetAssemblyName(args[0]).Version.ToString(3);
            var digest=Hash(bytes);
            foreach(string invalid in new[]{"1.5.1","1.5.2","1.5.3.0","1.6","1.6.1-beta","2.0.0/","02.0.0","999.1.1"}) {
                Expect(ConnectorUpdate.Parse(Manifest(invalid,digest),installed)==null,invalid);
            }
            Expect(ConnectorUpdate.Parse(Manifest("1.10.0",digest),installed)!=null,"numeric versions");
            Expect(ConnectorUpdate.Parse(Manifest("2.0.0","short"),installed)==null,"missing digest");
            Expect(ConnectorUpdate.Parse(Manifest(version,digest),new Version(version+".0"))==null,"no self-update");
            foreach(string s in new[]{"http://release-assets.githubusercontent.com/download","https://example.org/",
                "https://objects.githubusercontent.com:8443/","https://objects.githubusercontent.com.example.org/"})
                Expect(!ConnectorUpdate.Asset(new Uri(s)),"unexpected asset URL");
            Expect(ConnectorUpdate.Asset(new Uri("https://release-assets.githubusercontent.com/test")),"release redirect");
            var release=ConnectorUpdate.Parse(Manifest(version,digest),installed);
            Expect(release.Download=="https://github.com/netlibrary/pinbase-connect-desktop/releases/download/v"+version+"/Pinbase-Connect-Desktop.exe","fixed release");
            var folder=Path.Combine(Path.GetTempPath(),"Pinbase-Test-"+Guid.NewGuid().ToString("N"));
            try {
                var altered=(byte[])bytes.Clone();
                altered[altered.Length/2]^=1;
                Reject(()=>release.Stage(folder,altered));
                Expect(!Directory.Exists(folder),"unverified bytes not written");
                Reject(()=>ConnectorUpdate.Parse(Manifest("2.1.0",digest),installed).Stage(folder,bytes));
                using(var package=release.Stage(folder,bytes)) {
                    Expect(File.Exists(package.Lock.Name),"verified package");
                    bool locked=false;
                    try { using(File.OpenWrite(package.Lock.Name)) {} } catch(IOException) { locked=true; }
                    Expect(locked,"package locked until handoff");
                }
            } finally {
                ConnectorUpdate.Cleanup(folder);
                if(Directory.Exists(folder)) Directory.Delete(folder);
            }
            Console.WriteLine("Update manifest, version, host, digest, PE version, staging and file lock OK.");
        }
    }
}
