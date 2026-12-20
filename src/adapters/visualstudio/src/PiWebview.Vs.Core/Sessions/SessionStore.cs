// pi sessions for the header dropdown — 1:1 C# mirror of
// src/bridge/sessions.ts. Sessions live in
// %USERPROFILE%\.pi\agent\sessions\--<workspace>--\*.jsonl; the first record
// is the header {type:"session", id, cwd, name?}. Per-file cache keyed on mtime.

using System.Text;
using System.Text.Json;
using PiWebview.Vs.Protocol;

namespace PiWebview.Vs.Sessions;

public sealed class SessionStore
{
    public const string CliFlagsCustomType = "pi-webview-cli-flags";
    public const string SessionSettingsCustomType = "pi-webview-session-settings";

    private readonly Dictionary<string, (long Mtime, long Size, SessionInfo Info)> _cache = new();
    private readonly object _cacheGate = new();

    public string DefaultSessionDir() => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        ".pi", "agent", "sessions");

    public List<SessionInfo> ListSessions(string? dir = null, string? workspace = null)
    {
        dir ??= DefaultSessionDir();
        string[] projectDirs;
        try
        {
            projectDirs = Directory.GetDirectories(dir)
                .Select(Path.GetFileName)
                .OfType<string>()
                .ToArray();
        }
        catch (IOException)
        {
            return new List<SessionInfo>();
        }
        catch (UnauthorizedAccessException)
        {
            return new List<SessionInfo>();
        }

        // Prefer the project folder encoded by pi. Windows path casing and
        // separators can differ between the IDE, the session header, and the
        // folder created from the resolved cwd. If no folder matches, scan
        // the other project folders too and let the header cwd decide below.
        if (workspace is not null)
        {
            var matching = projectDirs
                .Where(d => ProjectFolderMatches(d, workspace))
                .ToArray();
            if (matching.Length > 0) projectDirs = matching;
        }

        var out_ = new List<SessionInfo>();
        foreach (var proj in projectDirs)
        {
            var projPath = Path.Combine(dir, proj);
            string[] files;
            try
            {
                files = Directory.GetFiles(projPath, "*.jsonl");
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                continue;
            }
            var decodedWorkspace = DecodeProjectFolder(proj);
            foreach (var f in files)
            {
                var info = CachedSessionInfo(f);
                if (workspace is not null &&
                    !SameWorkspace(info.Cwd, workspace) &&
                    !SameWorkspace(decodedWorkspace, workspace))
                {
                    continue;
                }
                out_.Add(info);
            }
        }

        out_.Sort((a, b) =>
        {
            var ta = a.LastActivity ?? a.Mtime ?? 0;
            var tb = b.LastActivity ?? b.Mtime ?? 0;
            var byTime = tb.CompareTo(ta);
            return byTime != 0 ? byTime : string.Compare(a.Path, b.Path, StringComparison.Ordinal);
        });
        return out_;
    }

    public SessionInfo GetSessionInfo(string path) => CachedSessionInfo(path);

    public void RenameSessionFile(string path, string name)
    {
        var sanitized = name.Replace("\r", " ").Replace("\n", " ").Trim();
        if (sanitized.Length == 0) throw new InvalidOperationException("empty session name");
        if (!path.EndsWith(".jsonl", StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
        {
            throw new InvalidOperationException("session not found");
        }
        if (!AppendSessionEntry(path, new Dictionary<string, object?>
        {
            ["type"] = "session_info",
            ["id"] = Guid.NewGuid().ToString(),
            ["name"] = sanitized,
        })) throw new InvalidOperationException("session not found");
    }

    public void DeleteSessionFile(string path)
    {
        if (!path.EndsWith(".jsonl", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("invalid path");
        }
        if (!File.Exists(path)) return; // idempotent
        File.Delete(path);
        lock (_cacheGate) _cache.Remove(path);
    }

    // --- fork (mirror of pi's SessionManager.forkFrom) -------------------------

    public record ForkResult(string Path);

    public ForkResult ForkSession(string sourcePath, string workspace, string? dir = null)
    {
        dir ??= DefaultSessionDir();
        var entries = ReadEntries(sourcePath)
            .Where(e => e is not null)
            .Select(e => e!)
            .ToList();
        var header = entries.FirstOrDefault(e => e.Type == "session");
        if (header.Type is null) throw new InvalidOperationException("invalid source session (no header)");

        var id = Guid.NewGuid().ToString();
        var timestamp = DateTime.UtcNow.ToString("o");
        var newHeader = new Dictionary<string, object?>
        {
            ["type"] = "session",
            ["version"] = header.Version ?? 3,
            ["id"] = id,
            ["timestamp"] = timestamp,
            ["cwd"] = workspace,
            ["parentSession"] = sourcePath,
        };
        var projDir = Path.Combine(dir, EncodeProjectFolder(workspace));
        Directory.CreateDirectory(projDir);
        var fileTimestamp = timestamp.Replace(':', '-').Replace('.', '-');
        var newPath = Path.Combine(projDir, $"{fileTimestamp}_{id}.jsonl");

        using (var stream = new FileStream(newPath, FileMode.CreateNew, FileAccess.Write))
        using (var writer = new StreamWriter(stream))
        {
            writer.Write(JsonSerializer.Serialize(newHeader, ProtocolJson.Options) + "\n");
            foreach (var entry in entries)
            {
                if (entry.Type == "session") continue;
                writer.Write(ForkEntryRaw(entry) + "\n");
            }
        }
        return new ForkResult(newPath);
    }

    private static string ForkEntryRaw(Entry entry)
    {
        if (entry.Type != "custom" ||
            entry.CustomType != SessionSettingsCustomType ||
            entry.Data is not JsonElement data ||
            data.ValueKind != JsonValueKind.Object)
        {
            return entry.Raw;
        }
        var root = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
            entry.Raw, ProtocolJson.Options) ?? new Dictionary<string, JsonElement>();
        var sanitized = data.EnumerateObject()
            .Where(property => property.Name != "browserToolPermissions")
            .ToDictionary(property => property.Name, property => property.Value.Clone());
        using var sanitizedDocument = JsonDocument.Parse(
            JsonSerializer.Serialize(sanitized, ProtocolJson.Options));
        root["data"] = sanitizedDocument.RootElement.Clone();
        return JsonSerializer.Serialize(root, ProtocolJson.Options);
    }

    // --- per-session CLI flags (settings block 3) ------------------------------

    public CliFlags ReadSessionCliFlags(string path)
    {
        var flags = new CliFlags();
        if (path.Length == 0 || !File.Exists(path)) return flags;
        try
        {
            foreach (var entry in ReadEntries(path))
            {
                if (entry is null) continue;
                if (entry.Type == "custom" &&
                    entry.CustomType == CliFlagsCustomType &&
                    entry.Data is JsonElement data &&
                    data.ValueKind == JsonValueKind.Object)
                {
                    flags.Clear();
                    foreach (var prop in data.EnumerateObject())
                    {
                        flags[prop.Name] = prop.Value.Clone();
                    }
                }
            }
        }
        catch (IOException)
        {
            // best effort
        }
        return flags;
    }

    // A missing file is normal for an empty session. Other failures reach Apply.
    public bool WriteSessionCliFlags(string path, Dictionary<string, JsonElement> flags) =>
        AppendSessionCustomEntry(path, CliFlagsCustomType, flags);

    // --- per-session webview settings ------------------------------------------

    public SessionSettings ReadSessionSettings(string path)
    {
        var settings = new SessionSettings();
        if (path.Length == 0 || !File.Exists(path)) return settings;
        try
        {
            foreach (var entry in ReadEntries(path))
            {
                if (entry?.Type != "custom" ||
                    entry.CustomType != SessionSettingsCustomType ||
                    entry.Data is not JsonElement data ||
                    data.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }
                settings = JsonSerializer.Deserialize<SessionSettings>(
                    data.GetRawText(), ProtocolJson.Options) ?? new SessionSettings();
            }
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
            // best effort
        }
        return settings;
    }

    public void WriteSessionSettings(string path, SessionSettings settings)
    {
        try { AppendSessionCustomEntry(path, SessionSettingsCustomType, settings); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Per-session UI preferences remain best effort.
        }
    }

    private bool AppendSessionCustomEntry(string path, string customType, object data) =>
        AppendSessionEntry(path, new Dictionary<string, object?>
        {
            ["type"] = "custom",
            ["customType"] = customType,
            ["data"] = data,
            ["id"] = Guid.NewGuid().ToString().Substring(0, 8),
        });

    private bool AppendSessionEntry(string path, Dictionary<string, object?> entry)
    {
        if (path.Length == 0) return false;
        FileStream stream;
        try
        {
            stream = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
        }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }

        try
        {
            using (stream)
            {
                var size = stream.Length;
                var (parentId, needsNewline) = ReadSessionTail(stream, size);
                if (stream.Seek(0, SeekOrigin.End) != size) throw new IOException("SESSION_TAIL_CHANGED");
                if (parentId is not null) entry["parentId"] = parentId;
                entry["timestamp"] = DateTime.UtcNow.ToString("o");
                var bytes = Encoding.UTF8.GetBytes((needsNewline ? "\n" : "") +
                    JsonSerializer.Serialize(entry, ProtocolJson.Options) + "\n");
                stream.Write(bytes, 0, bytes.Length);
            }
            return true;
        }
        finally
        {
            lock (_cacheGate) _cache.Remove(path);
        }
    }

    private static (string? ParentId, bool NeedsNewline) ReadSessionTail(FileStream stream, long size)
    {
        var buffer = new byte[64 * 1024];
        var fragments = new Stack<byte[]>();
        var needsNewline = false;

        // The last record can span blocks. Decode only once it is assembled.
        string? EntryId(int start, int count)
        {
            try
            {
                if (count == 0 && fragments.Count == 0) return null;
                using var line = new MemoryStream();
                line.Write(buffer, start, count);
                foreach (var fragment in fragments) line.Write(fragment, 0, fragment.Length);
                using var doc = JsonDocument.Parse(new ReadOnlyMemory<byte>(line.GetBuffer(), 0, (int)line.Length));
                var root = doc.RootElement;
                return root.ValueKind == JsonValueKind.Object &&
                    !(root.TryGetProperty("type", out var type) && type.ValueKind == JsonValueKind.String && type.GetString() == "session") &&
                    root.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
                    ? id.GetString()
                    : null;
            }
            catch (JsonException) { return null; }
            finally { fragments.Clear(); }
        }

        for (var end = size; end > 0;)
        {
            var length = (int)Math.Min(end, buffer.Length);
            var start = end - length;
            stream.Position = start;
            for (var offset = 0; offset < length;)
            {
                var read = stream.Read(buffer, offset, length - offset);
                if (read == 0) throw new EndOfStreamException("SESSION_TAIL_CHANGED");
                offset += read;
            }
            if (end == size) needsNewline = buffer[length - 1] != '\n';
            var lineEnd = length;
            for (var i = length - 1; i >= 0; i--)
            {
                if (buffer[i] != '\n') continue;
                var parentId = EntryId(i + 1, lineEnd - i - 1);
                if (!string.IsNullOrEmpty(parentId)) return (parentId, needsNewline);
                lineEnd = i;
            }
            if (lineEnd > 0)
            {
                var fragment = new byte[lineEnd];
                Buffer.BlockCopy(buffer, 0, fragment, 0, lineEnd);
                fragments.Push(fragment);
            }
            end = start;
        }
        return (EntryId(0, 0), needsNewline);
    }

    // --- internals --------------------------------------------------------------

    private sealed record Entry(string? Type, int? Version, string? CustomType, JsonElement? Data, string Raw);

    private static IEnumerable<Entry?> ReadEntries(string path)
    {
        foreach (var raw in ReadSessionLines(path))
        {
            if (string.IsNullOrWhiteSpace(raw)) continue;
            Entry? entry = null;
            try
            {
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) continue;
                entry = new Entry(
                    root.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null,
                    root.TryGetProperty("version", out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) ? n : null,
                    root.TryGetProperty("customType", out var ct) && ct.ValueKind == JsonValueKind.String ? ct.GetString() : null,
                    root.TryGetProperty("data", out var d) ? d.Clone() : null,
                    raw);
            }
            catch (JsonException) { }
            yield return entry;
        }
    }

    private static IEnumerable<string> ReadSessionLines(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var reader = new StreamReader(stream, Encoding.UTF8);
        while (reader.ReadLine() is { } line) yield return line;
    }

    private SessionInfo CachedSessionInfo(string path)
    {
        long mtime = 0;
        long sizeBytes = 0;
        try
        {
            var fi = new FileInfo(path);
            mtime = fi.LastWriteTimeUtc.ToFileTimeUtc();
            sizeBytes = fi.Length;
        }
        catch (IOException)
        {
            // file not reachable
        }
        lock (_cacheGate)
        {
            if (_cache.TryGetValue(path, out var hit) && hit.Mtime == mtime && hit.Size == sizeBytes) return hit.Info;
        }
        var info = new SessionInfo
        {
            Path = path,
            SizeBytes = sizeBytes == 0 ? null : sizeBytes,
            Mtime = mtime == 0 ? null : mtime
        };
        try { FillSessionInfo(path, info); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return info;
        }
        lock (_cacheGate) _cache[path] = (mtime, sizeBytes, info);
        return info;
    }

    private static void FillSessionInfo(string path, SessionInfo info)
    {
        var nodes = new Dictionary<string, (string? ParentId, SessionModel? Model)>();
        string? leafId = null;
        var count = 0;
        var compactionCount = 0;
        long? lastActivity = null;
        long? lastEventAt = null;
        foreach (var raw in ReadSessionLines(path))
        {
            if (raw.Trim().Length == 0) continue;
            JsonDocument doc;
            try
            {
                doc = JsonDocument.Parse(raw);
            }
            catch (JsonException)
            {
                continue;
            }
            using (doc)
            {
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) continue;
                var type = root.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String
                    ? t.GetString()
                    : null;
                if (type != "session" &&
                    root.TryGetProperty("timestamp", out var eventTimestamp) &&
                    eventTimestamp.ValueKind == JsonValueKind.String &&
                    DateTimeOffset.TryParse(eventTimestamp.GetString(), out var eventDate))
                {
                    lastEventAt = eventDate.ToUnixTimeMilliseconds();
                }
                if (type == "compaction") compactionCount++;

                if (type == "session")
                {
                    if (root.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String)
                    {
                        info.Id = id.GetString();
                    }
                    if (root.TryGetProperty("cwd", out var cwd) && cwd.ValueKind == JsonValueKind.String)
                    {
                        info.Cwd = cwd.GetString();
                    }
                }
                else if (type == "session_info" &&
                         root.TryGetProperty("name", out var name) && name.ValueKind == JsonValueKind.String)
                {
                    info.Name = name.GetString();
                }
                else if (type == "message")
                {
                    count++;
                    if (root.TryGetProperty("timestamp", out var ts) && ts.ValueKind == JsonValueKind.String &&
                        DateTimeOffset.TryParse(ts.GetString(), out var parsed))
                    {
                        lastActivity = Math.Max(lastActivity ?? 0, parsed.ToUnixTimeMilliseconds());
                    }
                    if (info.FirstMessage is null &&
                        root.TryGetProperty("message", out var m) &&
                        m.TryGetProperty("role", out var role) && role.ValueKind == JsonValueKind.String &&
                        role.GetString() == "user")
                    {
                        var text = UserText(m.TryGetProperty("content", out var c) ? c : default);
                        if (text.Length > 0) info.FirstMessage = text;
                    }
                }

                if (type != "session" &&
                    root.TryGetProperty("id", out var entryId) &&
                    entryId.ValueKind == JsonValueKind.String &&
                    entryId.GetString() is { Length: > 0 } entryNodeId)
                {
                    var parentId = root.TryGetProperty("parentId", out var parent) &&
                                   parent.ValueKind == JsonValueKind.String
                        ? parent.GetString()
                        : null;
                    SessionModel? model = null;
                    if (type == "model_change" &&
                        root.TryGetProperty("provider", out var provider) &&
                        provider.ValueKind == JsonValueKind.String &&
                        root.TryGetProperty("modelId", out var modelId) &&
                        modelId.ValueKind == JsonValueKind.String)
                    {
                        model = new SessionModel
                        {
                            Provider = provider.GetString()!,
                            Id = modelId.GetString()!,
                        };
                    }
                    else if (type == "message" &&
                             root.TryGetProperty("message", out var assistantMessage) &&
                             assistantMessage.TryGetProperty("role", out var assistantRole) &&
                             assistantRole.GetString() == "assistant" &&
                             assistantMessage.TryGetProperty("provider", out var assistantProvider) &&
                             assistantProvider.ValueKind == JsonValueKind.String &&
                             assistantMessage.TryGetProperty("model", out var assistantModelId) &&
                             assistantModelId.ValueKind == JsonValueKind.String)
                    {
                        model = new SessionModel
                        {
                            Provider = assistantProvider.GetString()!,
                            Id = assistantModelId.GetString()!,
                        };
                    }
                    nodes[entryNodeId] = (parentId, model);
                    leafId = entryNodeId;
                }
            }
        }
        while (leafId is not null && nodes.TryGetValue(leafId, out var node))
        {
            if (node.Model is not null)
            {
                info.Model = node.Model;
                break;
            }
            nodes.Remove(leafId); // Stop on a cyclic parent chain in a damaged session.
            leafId = node.ParentId;
        }
        if (count > 0) info.MessageCount = count;
        if (lastActivity is not null) info.LastActivity = lastActivity;
        if (lastEventAt is not null) info.LastEventAt = lastEventAt;
        info.CompactionCount = compactionCount;
    }

    private static string UserText(JsonElement content)
    {
        if (content.ValueKind == JsonValueKind.String) return content.GetString()!.Trim();
        if (content.ValueKind == JsonValueKind.Array)
        {
            return string.Join(" ", content.EnumerateArray()
                .Select(b => b.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() ?? "" : "")
                .Where(s => s.Length > 0))
                .Trim();
        }
        return "";
    }

    // Same convention as pi: the folder name encodes the workspace.
    // On Windows separators and ':' become '-' (--C--proj--, like pi's real
    // folders); on Linux it equals replace('/', '-'). The round-trip is not
    // faithful (pi's known limit): matching uses the exact target.
    private static bool IsWindowsWorkspace(string path) =>
        (path.Length >= 3 && char.IsLetter(path[0]) && path[1] == ':' &&
         (path[2] == '\\' || path[2] == '/')) || path.Contains('\\');

    private static string NormalizeWindowsWorkspace(string path) =>
        path.Replace('/', '\\').TrimEnd('\\');

    public static bool SameWorkspace(string? left, string right)
    {
        if (left is null) return false;
        if (string.Equals(left, right, StringComparison.Ordinal)) return true;
        return IsWindowsWorkspace(left) && IsWindowsWorkspace(right) &&
            string.Equals(
                NormalizeWindowsWorkspace(left),
                NormalizeWindowsWorkspace(right),
                StringComparison.OrdinalIgnoreCase);
    }

    private static bool ProjectFolderMatches(string folder, string workspace)
    {
        var target = EncodeProjectFolder(workspace);
        if (string.Equals(folder, target, StringComparison.Ordinal)) return true;
        if (IsWindowsWorkspace(workspace) &&
            string.Equals(folder, target, StringComparison.OrdinalIgnoreCase)) return true;
        return SameWorkspace(DecodeProjectFolder(folder), workspace);
    }

    public static string? DecodeProjectFolder(string name)
    {
        if (!name.StartsWith("--") || !name.EndsWith("--")) return null;
        var inner = name.Substring(2, name.Length - 4);
        if (inner.Length == 0) return null;
        return "/" + inner.Replace('-', '/');
    }

    public static string EncodeProjectFolder(string path)
    {
        var inner = new string(path.Select(ch => ch is '/' or '\\' or ':' ? '-' : ch).ToArray())
            .TrimStart('-');
        return $"--{inner}--";
    }
}
