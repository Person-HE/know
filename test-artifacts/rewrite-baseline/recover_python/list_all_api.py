import json
import re

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

# 提取所有 router.get/post/put/delete 路径
api_paths = set()

with open(jsonl_path, 'r', encoding='utf-8') as f:
    for line in f:
        if 'router.' not in line and 'app.' not in line:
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
            content_str = inp.get('content', '') or inp.get('new_string', '')
            if not content_str:
                continue
            
            # 匹配 router.get('/xxx') 之类的
            matches = re.findall(r"(?:router|app)\.(get|post|put|delete|patch)\s*\(\s*['\"`]([^'\"`]+)['\"`]", content_str)
            for method, path in matches:
                api_paths.add(f"{method.upper()} {path}")

print(f"Total API endpoints found: {len(api_paths)}")
print("\nAll API paths:")
for p in sorted(api_paths):
    print(f"  {p}")
