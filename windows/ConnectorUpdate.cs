using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Pinbase {
    // Pinbase selects a release. Only the fixed GitHub repository supplies its installer.
    sealed class ConnectorUpdate {
        public static readonly Version Installed=Assembly.GetExecutingAssembly().GetName().Version;
        const string Manifest="https://pinbase.app/agent-connector.json";
        const string Releases="https://github.com/netlibrary/pinbase-connect-desktop/releases/download/v";
        const int Limit=16*1024*1024;
        static ConnectorUpdate() { ServicePointManager.SecurityProtocol=SecurityProtocolType.SystemDefault; }
        public readonly Version Version;
        readonly string hash;
        internal string Download { get { return Releases+Version.ToString(3)+"/Pinbase-Connect-Desktop.exe"; } }
        ConnectorUpdate(Version version,string sha) { Version=version; hash=sha; }

        sealed class Release {
            public string version { get; set; }
            public string sha256 { get; set; }
        }

        internal static ConnectorUpdate Parse(string json, Version installed) {
            var entry=new JavaScriptSerializer {MaxJsonLength=2048,RecursionLimit=4}.Deserialize<Release>(json);
            Version version;
            if(entry==null || !System.Version.TryParse(entry.version,out version) || version.Build<0 ||
               version.Revision!=-1 || version.ToString(3)!=entry.version || version<=installed ||
               version.Major>255 || version.Minor>255 || version.Build>65535 ||
               !Regex.IsMatch(entry.sha256 ?? "",@"\A[0-9a-f]{64}\z")) return null;
            return new ConnectorUpdate(version,entry.sha256);
        }

        internal static bool Asset(Uri target) {
            return target!=null && target.IsAbsoluteUri && target.Scheme==Uri.UriSchemeHttps &&
                target.IsDefaultPort && target.UserInfo=="" &&
                (target.Host=="release-assets.githubusercontent.com" || target.Host=="objects.githubusercontent.com");
        }

        static async Task<byte[]> Read(string address,int limit,bool github) {
            using(var client=new HttpClient(new HttpClientHandler {AllowAutoRedirect=false,UseCookies=false}))
            using(var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(github?90:15))) {
                var token=deadline.Token;
                var url=new Uri(address);
                client.DefaultRequestHeaders.UserAgent.ParseAdd("Pinbase-Agent-Connector/"+Installed.ToString(3));
                for(int hop=0;hop<=1;hop++) {
                    using(var response=await client.GetAsync(url,HttpCompletionOption.ResponseHeadersRead,token).ConfigureAwait(false)) {
                        if(github && hop==0 && (response.StatusCode==HttpStatusCode.Redirect ||
                            response.StatusCode==HttpStatusCode.SeeOther) && Asset(response.Headers.Location)) {
                            url=response.Headers.Location;
                            continue;
                        }
                        if(response.StatusCode!=HttpStatusCode.OK || response.Content.Headers.ContentLength>limit)
                            throw new InvalidDataException();
                        using(var source=await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using(var cancel=token.Register(source.Dispose))
                        using(var result=new MemoryStream()) {
                            byte[] buffer=new byte[32768];
                            int n;
                            while((n=await source.ReadAsync(buffer,0,buffer.Length,token).ConfigureAwait(false))>0) {
                                if(result.Length+n>limit) throw new InvalidDataException();
                                result.Write(buffer,0,n);
                            }
                            return result.ToArray();
                        }
                    }
                }
                throw new InvalidDataException();
            }
        }

        public static async Task<ConnectorUpdate> Latest() {
            return Parse(Encoding.UTF8.GetString(await Read(Manifest,2048,false).ConfigureAwait(false)),Installed);
        }

        public async Task<Package> Fetch(string folder) {
            // Recheck the published version and digest after the user clicks.
            var latest=await Latest().ConfigureAwait(false);
            if(latest==null || latest.Version!=Version || latest.hash!=hash) throw new InvalidDataException();
            return Stage(folder,await Read(Download,Limit,true).ConfigureAwait(false));
        }

        internal Package Stage(string folder,byte[] content) {
            if(content.Length==0 || content.Length>Limit) throw new InvalidDataException();
            using(var sha=SHA256.Create()) {
                string actual=BitConverter.ToString(sha.ComputeHash(content)).Replace("-","").ToLowerInvariant();
                if(actual!=hash) throw new InvalidDataException();
            }
            Directory.CreateDirectory(folder);
            string file=Path.Combine(folder,"Setup-"+Guid.NewGuid().ToString("N")+".exe");
            using(var output=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                output.Write(content,0,content.Length);
            // Keep the verified file locked against replacement until the OS starts it.
            var package=new Package(file);
            try {
                using(var sha=SHA256.Create()) {
                    if(BitConverter.ToString(sha.ComputeHash(package.Lock)).Replace("-","").ToLowerInvariant()!=hash)
                        throw new InvalidDataException();
                }
                var embedded=AssemblyName.GetAssemblyName(file).Version;
                if(embedded.ToString(3)!=Version.ToString(3)) throw new InvalidDataException();
                return package;
            } catch { package.Dispose(); throw; }
        }
        internal static void Cleanup(string folder) {
            try {
                if(!Directory.Exists(folder)) return;
                foreach(string file in Directory.EnumerateFiles(folder,"Setup-*.exe")) {
                    if(Regex.IsMatch(Path.GetFileName(file),@"\ASetup-[0-9a-f]{32}\.exe\z"))
                        try { File.Delete(file); } catch(IOException) {} catch(UnauthorizedAccessException) {}
                }
            } catch(IOException) {} catch(UnauthorizedAccessException) {}
        }

        internal sealed class Package : IDisposable {
            internal readonly FileStream Lock;
            internal Package(string path) {
                Lock=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
            }
            public void Start() {
                using(var current=Process.GetCurrentProcess())
                using(var child=Process.Start(new ProcessStartInfo(Lock.Name,"--update "+current.Id) {
                    UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(Lock.Name)
                })) if(child==null) throw new InvalidOperationException();
            }
            public void Dispose() { Lock.Dispose(); }
        }
    }
}
