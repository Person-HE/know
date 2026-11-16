import json
import os

jsonl_files = [
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\6cdb5eb4-193b-4ad5-a3be-02d0fc6d2eda.jsonl",
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl",
]

orig_root = r"D:\project\Tool\Know"
# 要提取的目录：src/server
target_dir = os.path.join(orig_root, "src", "server").replace('/', os.sep).lower()

file_versions = {}

for jsonl_path in jsonl_files:
    print(f"Processing: {os.path.basename(jsonl_path)}")
    with open(jsonl_path, 'r', encoding='utf-8') as f:
        for line in f:
            try:
                obj = json.loads(line)
            except:
                continue
            
            if obj.get('type') != 'assistant':
                continue
            
            msg = obj.get('message', {})
            content = msg.get('content', [])
            
            for block in content:
                if block.get('type') != 'tool_use':
                    continue
                
                name = block.get('name', '')
                inp = block.get('input', {})
                file_path = inp.get('file_path', '').replace('/', os.sep).lower()
                
                if not file_path.startswith(target_dir):
                    continue
                
                if name == 'Write':
                    file_versions[file_path] = inp.get('content', '')
                
                elif name == 'Edit' and file_path in file_versions:
                    old_str = inp.get('old_string', '')
                    new_str = inp.get('new_string', '')
                    if old_str in file_versions[file_path]:
                        file_versions[file_path] = file_versions[file_path].replace(old_str, new_str, 1)

print(f"\nTotal server files recovered: {len(file_versions)}")

# 写到临时目录查看
output_base = r"D:\projects\SystemSOP\Know\recover_python\ts_server_recovered"
for norm_path, content in file_versions.items():
    rel = norm_path.replace(target_dir, '').lstrip(os.sep)
    out_path = os.path.join(output_base, rel)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(content)

print(f"All files written to {output_base}")

# 列出所有文件
print("\nFile list:")
for p in sorted(file_versions.keys()):
    rel = p.replace(target_dir, '').lstrip(os.sep)
    print(f"  {rel} ({len(file_versions[p])} chars)")
