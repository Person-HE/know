import json
import sys

jsonl_path = r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl"

# 找前10个包含 write/edit 相关的 tool call
found = 0
with open(jsonl_path, 'r', encoding='utf-8') as f:
    for i, line in enumerate(f):
        if found >= 10:
            break
        try:
            obj = json.loads(line)
        except:
            continue
        
        # 找 assistant 消息里的 tool_calls
        if obj.get('type') == 'assistant':
            msg = obj.get('message', {})
            tool_calls = msg.get('tool_calls', [])
            for tc in tool_calls:
                func = tc.get('function', {})
                name = func.get('name', '')
                if 'write' in name.lower() or 'edit' in name.lower() or 'create' in name.lower():
                    args_str = func.get('arguments', '{}')
                    try:
                        args = json.loads(args_str)
                    except:
                        args = {}
                    # 看看有没有 path/file_path 之类的字段
                    path = args.get('path') or args.get('file_path') or args.get('target_file') or ''
                    if 'know-rag' in str(path) or 'know' in str(path).lower():
                        print(f"Line {i}: tool={name}, path={path}")
                        print(f"  args keys: {list(args.keys())}")
                        found += 1
                        if found <= 3:
                            print(f"  args preview: {json.dumps(args, ensure_ascii=False)[:500]}")
                        print()
