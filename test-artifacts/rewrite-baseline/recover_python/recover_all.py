import json
import os
from collections import defaultdict

# 两个会话文件，按时间顺序：先早的，后晚的
jsonl_files = [
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\6cdb5eb4-193b-4ad5-a3be-02d0fc6d2eda.jsonl",  # 10月20号
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl",  # 11月4号
]

# 原始项目根路径
orig_root = r"D:\project\Tool\Know"
# 恢复到的目标路径
target_root = r"D:\projects\SystemSOP\Know"

# 存储每个文件的最新内容
file_versions = {}
# 记录每个文件的操作历史
file_ops = defaultdict(list)

def normalize_path(p):
    """统一路径格式"""
    return p.replace('/', os.sep).replace('\\', os.sep).lower()

for jsonl_path in jsonl_files:
    print(f"Processing: {os.path.basename(jsonl_path)}")
    with open(jsonl_path, 'r', encoding='utf-8') as f:
        for line_num, line in enumerate(f):
            try:
                obj = json.loads(line)
            except:
                continue
            
            if obj.get('type') != 'assistant':
                continue
            
            msg = obj.get('message', {})
            content = msg.get('content', [])
            timestamp = obj.get('timestamp', '')
            
            for block in content:
                if block.get('type') != 'tool_use':
                    continue
                
                name = block.get('name', '')
                inp = block.get('input', {})
                
                if name == 'Write':
                    file_path = inp.get('file_path', '')
                    content_str = inp.get('content', '')
                    if file_path:
                        norm_path = normalize_path(file_path)
                        file_versions[norm_path] = content_str
                        file_ops[norm_path].append((timestamp, 'write', len(content_str)))
                
                elif name == 'Edit':
                    file_path = inp.get('file_path', '')
                    old_str = inp.get('old_string', '')
                    new_str = inp.get('new_string', '')
                    if file_path:
                        norm_path = normalize_path(file_path)
                        # 如果文件当前版本里有 old_str，就替换
                        if norm_path in file_versions:
                            current = file_versions[norm_path]
                            if old_str in current:
                                updated = current.replace(old_str, new_str, 1)
                                file_versions[norm_path] = updated
                                file_ops[norm_path].append((timestamp, 'edit', len(updated)))
                            else:
                                # old_str 没找到，记录一下
                                file_ops[norm_path].append((timestamp, 'edit_failed', 0))
                        else:
                            file_ops[norm_path].append((timestamp, 'edit_no_file', 0))

print(f"\nTotal files recovered: {len(file_versions)}")

# 按目录统计
dir_counts = defaultdict(int)
for p in file_versions.keys():
    rel = p.replace(normalize_path(orig_root), '')
    parts = rel.split(os.sep)
    if len(parts) > 1:
        top_dir = parts[1]
        dir_counts[top_dir] += 1

print("\nFiles by top directory:")
for d, c in sorted(dir_counts.items(), key=lambda x: -x[1]):
    print(f"  {d}/: {c} files")

# 筛选出 know-rag 和 coach 目录下的文件
recovered_files = {}
for norm_path, content in file_versions.items():
    rel_path = norm_path.replace(normalize_path(orig_root), '')
    # 只要 know-rag/ 和 coach/ 下的
    if rel_path.startswith(os.sep + 'know-rag') or rel_path.startswith(os.sep + 'coach'):
        recovered_files[rel_path] = content

print(f"\nknow-rag + coach files to restore: {len(recovered_files)}")

# 开始写入文件
written = 0
for rel_path, content in recovered_files.items():
    target_path = target_root + rel_path
    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    with open(target_path, 'w', encoding='utf-8') as f:
        f.write(content)
    written += 1

print(f"Written {written} files to {target_root}")

# 保存恢复清单
manifest_path = os.path.join(target_root, 'recover_python', 'recovery_manifest.json')
os.makedirs(os.path.dirname(manifest_path), exist_ok=True)
manifest = {
    'total_files': len(recovered_files),
    'files': list(recovered_files.keys())
}
with open(manifest_path, 'w', encoding='utf-8') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(f"Manifest saved to {manifest_path}")
