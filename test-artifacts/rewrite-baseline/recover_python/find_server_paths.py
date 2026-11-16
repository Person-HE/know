import json

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

paths = set()

with open(jsonl_path, 'r', encoding='utf-8') as f:
    for line in f:
        if 'file_path' not in line:
            continue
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
            inp = block.get('input', {})
            fp = inp.get('file_path', '')
            if 'server' in fp.lower():
                paths.add(fp)

print("All paths containing 'server':")
for p in sorted(paths):
    print(f"  {p}")
