using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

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
            throw new Exception("Invalid update was accepted");
        }

        // Every expected request must be made exactly once, in order, without network access.
        sealed class Route : HttpMessageHandler {
            readonly Queue<KeyValuePair<string,HttpResponseMessage>> steps=new Queue<KeyValuePair<string,HttpResponseMessage>>();
            internal Route Reply(string url,int status,string location=null,byte[] body=null) {
                var response=new HttpResponseMessage((HttpStatusCode)status);
                if(location!=null) response.Headers.Location=new Uri(location,UriKind.RelativeOrAbsolute);
                if(body!=null) response.Content=new ByteArrayContent(body);
                steps.Enqueue(new KeyValuePair<string,HttpResponseMessage>(url,response));
                return this;
            }
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token) {
                Expect(steps.Count!=0,"unexpected extra request");
                var step=steps.Dequeue();
                Expect(request.Method==HttpMethod.Get && request.RequestUri.OriginalString==step.Key,"unexpected URL");
                return Task.FromResult(step.Value);
            }
            internal void Check(ConnectorUpdate release,byte[] expected=null) {
                if(expected==null) Reject(()=>ConnectorUpdate.Read(release,this).GetAwaiter().GetResult());
                else Expect(Hash(ConnectorUpdate.Read(release,this).GetAwaiter().GetResult())==Hash(expected),"downloaded bytes");
                Expect(steps.Count==0,"missing request");
            }
        }

        static void CheckDownloads(ConnectorUpdate release,byte[] bytes) {
            const string manifest="https://pinbase.app/agent-connector.json";
            const string asset="https://release-assets.githubusercontent.com/download?name=test";
            const string mirror="https://objects.githubusercontent.com/download";
            string original=release.Download;
            string moved="https://github.com/netlibrary/pinbase-desktop/releases/download/v"+
                release.Version.ToString(3)+"/Pinbase-Connect-Desktop.exe";
            new Route().Reply(original,200,body:bytes).Check(release,bytes);
            new Route().Reply(original,302,asset).Reply(asset,200,body:bytes).Check(release,bytes);
            new Route().Reply(original,303,mirror).Reply(mirror,200,body:bytes).Check(release,bytes);
            new Route().Reply(original,301,moved).Reply(moved,302,asset).Reply(asset,200,body:bytes).Check(release,bytes);
            new Route().Reply(original,301,moved).Reply(moved,303,mirror).Reply(mirror,200,body:bytes).Check(release,bytes);
            new Route().Reply(original,301,moved).Reply(moved,302,asset).Reply(asset,200,body:new byte[ConnectorUpdate.Limit+1]).Check(release);
            new Route().Reply(manifest,200,body:new byte[2048]).Check(null,new byte[2048]);
            new Route().Reply(manifest,200,body:new byte[2049]).Check(null);
            new Route().Reply(manifest,301,moved).Check(null);
            new Route().Reply(manifest,302,asset).Check(null);
            foreach(string target in new[]{null, original, asset, "/netlibrary/pinbase-desktop",
                moved.Replace("https://","http://"),moved.Replace("github.com","github.com.example.org"),
                moved.Replace("github.com","github.com:8443"),moved.Replace("github.com","user@github.com"),
                moved.Replace("netlibrary","other"),moved.Replace("pinbase-desktop","other"),
                moved.Replace("/v"+release.Version.ToString(3)+"/","/v0.0.1/"),
                moved.Replace(".exe",".zip"),moved+"?file=other",moved+"#fragment"})
                new Route().Reply(original,301,target).Check(release);
            new Route().Reply(original,302,moved).Check(release);
            new Route().Reply(original,301,moved).Reply(moved,301,moved).Check(release);
            new Route().Reply(original,301,moved).Reply(moved,302,"https://example.org/download").Check(release);
            new Route().Reply(original,302,asset).Reply(asset,302,mirror).Check(release);
            new Route().Reply(original,301,moved).Reply(moved,302,asset).Reply(asset,301,original).Check(release);
        }
        static void Main(string[] args) {
            if(args.Length==2 && args[0]=="--published") {
                var published=ConnectorUpdate.Latest().GetAwaiter().GetResult();
                Expect(published!=null && published.Version.ToString(3)==args[1],"published version");
                // Versions up to 1.9.2 depend on the outer entry. They load at most 16 MB.
                var small=ConnectorUpdate.Parse(Encoding.UTF8.GetString(ConnectorUpdate.Read().GetAwaiter().GetResult()),new Version("0.0.0.0"),true);
                Expect(small!=null,"outer entry");
                if(small.Version!=published.Version) {
                    var body=ConnectorUpdate.Read(small).GetAwaiter().GetResult();
                    Expect(small.Digest==Hash(body) && body.Length<=16*1024*1024 && small.Version<published.Version,"outer release");
                    Console.WriteLine("Verified the release for older versions "+small.Version+" ("+body.Length+" bytes).");
                }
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
            // The outer entry is for older versions. A wrong inner one never falls back to it.
            Func<string,string,string> pair=(outer,inner)=>outer.TrimEnd('}')+",\"next\":"+inner+"}";
            Expect(ConnectorUpdate.Parse(pair(Manifest("1.9.3",digest),Manifest("1.10.0",digest)),installed).Version.ToString(3)=="1.10.0","large release");
            Expect(ConnectorUpdate.Parse(pair(Manifest("1.9.3",digest),Manifest("1.10.0","short")),installed)==null,"no fallback");
            Expect(ConnectorUpdate.Parse(pair(Manifest("1.9.3",digest),Manifest("1.10.0",digest)),installed,true).Version.ToString(3)=="1.9.3","outer entry");
            Expect(ConnectorUpdate.Parse(pair(Manifest("1.9.3",digest),"null"),installed).Version.ToString(3)=="1.9.3","no large release");
            Expect(ConnectorUpdate.Parse(Manifest(version,digest),new Version(version+".0"))==null,"no self-update");
            foreach(string s in new[]{"http://release-assets.githubusercontent.com/download","https://example.org/",
                "https://objects.githubusercontent.com:8443/","https://objects.githubusercontent.com.example.org/"})
                Expect(!ConnectorUpdate.Asset(new Uri(s)),"unexpected asset URL");
            Expect(ConnectorUpdate.Asset(new Uri("https://release-assets.githubusercontent.com/test")),"release redirect");
            var release=ConnectorUpdate.Parse(Manifest(version,digest),installed);
            Expect(release.Download=="https://github.com/netlibrary/pinbase-connect-desktop/releases/download/v"+version+"/Pinbase-Connect-Desktop.exe","fixed release");
            CheckDownloads(release,bytes);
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
            Console.WriteLine("Update manifest, repository move, redirects, version, host, digest, PE version, staging and file lock OK.");
        }
    }
}
