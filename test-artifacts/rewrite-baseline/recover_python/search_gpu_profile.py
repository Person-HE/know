import json

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

found = 0
with open(jsonl_path, 'r', encoding='utf-8') as f:
    for i, line in enumerate(f):
        if 'gpu_profile' in line:
            found += 1
            if found <= 3:
                print(f"Line {i}: found gpu_profile")
                # 看看这一行的类型
                try:
                    obj = json.loads(line)
                    print(f"  type: {obj.get('type')}")
                    if obj.get('type') == 'assistant':
                        content = obj.get('message', {}).get('content', [])
                        for block in content:
                            if block.get('type') == 'tool_use':
                                print(f"  tool: {block.get('name')}")
                                inp = block.get('input', {})
                                if 'file_path' in inp:
                                    print(f"  file: {inp['file_path']}")
                except:
                    pass
                print()

print(f"Total lines with gpu_profile: {found}")
