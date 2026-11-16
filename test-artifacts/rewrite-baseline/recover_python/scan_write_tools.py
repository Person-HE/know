import json
from collections import Counter

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

tool_counter = Counter()
write_ops = []

with open(jsonl_path, 'r', encoding='utf-8') as f:
    for i, line in enumerate(f):
        try:
            obj = json.loads(line)
        except:
            continue
        
        if obj.get('type') == 'assistant':
            msg = obj.get('message', {})
            content = msg.get('content', [])
            for block in content:
                if block.get('type') == 'tool_use':
                    name = block.get('name', '')
                    tool_counter[name] += 1
                    # 找写文件的工具
                    if name in ('Write', 'Edit', 'NotebookEdit', 'MultiEdit'):
                        inp = block.get('input', {})
                        path = inp.get('file_path') or inp.get('path') or ''
                        write_ops.append((i, name, path))

print("All tools used:")
for name, count in tool_counter.most_common(30):
    print(f"  {name}: {count}")

print(f"\nTotal write/edit operations: {len(write_ops)}")
print("\nFirst 20 write/edit ops:")
for i, name, path in write_ops[:20]:
    print(f"  Line {i}: {name} -> {path}")
