import json

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

count = 0
with open(jsonl_path, 'r', encoding='utf-8') as f:
    for i, line in enumerate(f):
        try:
            obj = json.loads(line)
        except:
            continue
        
        if obj.get('type') == 'assistant':
            count += 1
            if count <= 3:
                print(f"=== Line {i}, assistant message ===")
                print(json.dumps(obj, ensure_ascii=False, indent=2)[:2000])
                print()
        if count >= 3:
            break

print(f"Total assistant messages in first 1000 lines: {count}")
