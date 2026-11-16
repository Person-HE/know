import json
from collections import Counter

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

tool_counter = Counter()
with open(jsonl_path, 'r', encoding='utf-8') as f:
    for i, line in enumerate(f):
        if i > 10000:  # 先扫前1万行
            break
        try:
            obj = json.loads(line)
        except:
            continue
        
        if obj.get('type') == 'assistant':
            msg = obj.get('message', {})
            tool_calls = msg.get('tool_calls', [])
            for tc in tool_calls:
                func = tc.get('function', {})
                name = func.get('name', '')
                tool_counter[name] += 1

print("Tool names found:")
for name, count in tool_counter.most_common(30):
    print(f"  {name}: {count}")
