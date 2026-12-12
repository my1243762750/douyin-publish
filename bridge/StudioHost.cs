using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal static class StudioHost
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string Home = AppDomain.CurrentDomain.BaseDirectory;
    static readonly BinaryReader Input = new BinaryReader(Console.OpenStandardInput());
    static readonly BinaryWriter Output = new BinaryWriter(Console.OpenStandardOutput());
    const int ChunkSize = 384 * 1024;

    static Dictionary<string, string> Read()
    {
        int length = Input.ReadInt32();
        if (length <= 0 || length > 64 * 1024) throw new InvalidDataException("消息长度无效");
        byte[] bytes = Input.ReadBytes(length);
        if (bytes.Length != length) throw new EndOfStreamException();
        return Json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(bytes));
    }

    static void Reply(object value)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(value));
        Output.Write(bytes.Length);
        Output.Write(bytes);
        Output.Flush();
    }

    static void Main(string[] args)
    {
        try {
            var config = Json.Deserialize<Dictionary<string, string>>(File.ReadAllText(Path.Combine(Home, "config.json")));
            if (args.Length == 0) throw new InvalidDataException("缺少浏览器来源");
            if (args[0] == config["edgeOrigin"]) Send(config);
            else if (args[0] == config["chromeOrigin"]) Receive();
            else throw new InvalidDataException("扩展来源无效");
        } catch (EndOfStreamException) {
            // The browser closed the port.
        } catch (Exception error) {
            Reply(new { error = error.Message });
        }
    }

    static string JobPath(string token)
    {
        if (!Regex.IsMatch(token, @"\A[a-f0-9]{32}\z")) throw new InvalidDataException("任务编号无效");
        return Path.Combine(Home, "jobs", token + ".json");
    }

    static void Send(Dictionary<string, string> config)
    {
        if (Read()["op"] != "ping") throw new InvalidDataException("连接请求无效");
        Reply(new { ready = true, protocol = 2 });
        var job = Read();
        string vid = job["vid"], media = Path.GetFullPath(job["path"]);
        string stem = Path.GetFileNameWithoutExtension(media);
        bool namedVideo = String.Equals(new DirectoryInfo(Path.GetDirectoryName(media)).Name, "FreshDouyin", StringComparison.OrdinalIgnoreCase)
            && Regex.IsMatch(stem, @"\A" + Regex.Escape(vid) + @"(?: \([0-9]+\))?\z");
        // Edge can save a page-owned blob under its UUID instead of the suggested path.
        // Bind the actual file to the browser's completed download record.
        string blobId, size;
        Guid uuid;
        long expected;
        bool namedBlob = job.TryGetValue("blobId", out blobId) && Guid.TryParseExact(blobId, "D", out uuid)
            && String.Equals(stem, blobId, StringComparison.OrdinalIgnoreCase);
        if (job["op"] != "send" || !Regex.IsMatch(vid, @"\A[0-9]+\z") || !(namedVideo || namedBlob) ||
            !Regex.IsMatch(Path.GetExtension(media), @"\A\.(mp4|webm|mov)\z", RegexOptions.IgnoreCase) ||
            job["caption"].Length > 4000 || !File.Exists(media) ||
            !job.TryGetValue("size", out size) || !Int64.TryParse(size, out expected) || expected <= 0 ||
            new FileInfo(media).Length != expected)
            throw new InvalidDataException("未找到与所选视频对应的下载文件");

        string token = Guid.NewGuid().ToString("N"), path = JobPath(token);
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        using (var received = new EventWaitHandle(false, EventResetMode.ManualReset, token + "-received"))
        using (var failed = new EventWaitHandle(false, EventResetMode.ManualReset, token + "-failed"))
        using (var progress = new EventWaitHandle(false, EventResetMode.AutoReset, token + "-progress"))
        try {
            File.WriteAllText(path, Json.Serialize(job));
            string profile = config["profile"];
            if (!Regex.IsMatch(profile, @"\A(Default|Profile [0-9]+)\z")) throw new InvalidDataException("Chrome 配置名称无效");
            string url = "https://www.tiktok.com/tiktokstudio/upload?from=webapp&tab=video#freshdouyin=" + token;
            using (Process.Start(new ProcessStartInfo(config["chrome"], "--profile-directory=\"" + profile + "\" \"" + url + "\"") { UseShellExecute = false })) {}
            var signals = new WaitHandle[] { received, failed, progress };
            int result;
            do { result = WaitHandle.WaitAny(signals, TimeSpan.FromSeconds(150)); } while (result == 2);
            if (result == 1) throw new IOException("Chrome 未接收完整文件，请检查接收端提示后重试");
            if (result != 0) throw new IOException("Chrome 接收超时，请检查接收扩展和上传页后重试");
            Reply(new { accepted = true, size = expected });
        } finally { File.Delete(path); }
    }

    static void Receive()
    {
        var request = Read();
        if (request["op"] != "open") throw new InvalidDataException("接收请求无效");
        string path = JobPath(request["token"]);
        if (!File.Exists(path) || DateTime.UtcNow - File.GetLastWriteTimeUtc(path) > TimeSpan.FromMinutes(3))
            throw new FileNotFoundException("此上传任务已失效，请从 Edge 重新发送");
        // Moving the ticket gives exactly one receiver ownership of the file.
        string claimed = path + ".reading";
        string token = request["token"];
        using (var received = EventWaitHandle.OpenExisting(token + "-received"))
        using (var failed = EventWaitHandle.OpenExisting(token + "-failed"))
        using (var progress = EventWaitHandle.OpenExisting(token + "-progress")) {
            File.Move(path, claimed);
            try {
                Dictionary<string, string> job;
                try { job = Json.Deserialize<Dictionary<string, string>>(File.ReadAllText(claimed)); }
                finally { File.Delete(claimed); }
                progress.Set();
                ReadVideo(job, progress);
                received.Set();
                Reply(new { accepted = true });
            } catch {
                failed.Set();
                throw;
            }
        }
    }

    static void ReadVideo(Dictionary<string, string> job, EventWaitHandle progress)
    {
        using (var video = File.OpenRead(job["path"])) {
            long expected;
            if (!Int64.TryParse(job["size"], out expected) || expected <= 0 || expected != video.Length)
                throw new InvalidDataException("待传文件大小已改变，请从 Edge 重新发送");
            Reply(new { protocol = 2, name = job["vid"] + Path.GetExtension(job["path"]), size = expected, caption = job["caption"] });
            var chunk = new byte[ChunkSize];
            while (video.Position < video.Length) {
                if (Read()["op"] != "next") throw new InvalidDataException("文件请求无效");
                int count = video.Read(chunk, 0, chunk.Length);
                if (count == 0) throw new IOException("视频读取中断");
                Reply(new { bytes = Convert.ToBase64String(chunk, 0, count) });
                progress.Set();
            }
            var receipt = Read();
            if (receipt["op"] != "received" || receipt["size"] != job["size"])
                throw new InvalidDataException("Chrome 未确认完整接收视频");
        }
    }
}
