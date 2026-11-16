import json
import os

# 两个会话文件
jsonl_files = [
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\6cdb5eb4-193b-4ad5-a3be-02d0fc6d2eda.jsonl",
    r"D:\ai-data\qoder-cn\projects\D--project-Tool-Know\21741246-13a4-48ff-8306-0e4d67dabbeb.jsonl",
]

# 要提取的文件路径（相对 know-rag/src/know_rag/）
target_file = "config.py"
orig_root = r"D:\project\Tool\Know"
target_path = orig_root + os.sep + "know-rag" + os.sep + "src" + os.sep + "know_rag" + os.sep + target_file

final_content = None
edits_applied = 0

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
                
                if file_path != target_path.lower():
                    continue
                
                if name == 'Write':
                    final_content = inp.get('content', '')
                    edits_applied += 1
                    print(f"  Write: {len(final_content)} chars")
                
                elif name == 'Edit' and final_content:
                    old_str = inp.get('old_string', '')
                    new_str = inp.get('new_string', '')
                    if old_str in final_content:
                        final_content = final_content.replace(old_str, new_str, 1)
                        edits_applied += 1
                        print(f"  Edit: applied")

print(f"\nTotal operations: {edits_applied}")
print(f"Final size: {len(final_content)} chars")

# 写到目标位置
output_path = r"D:\projects\SystemSOP\Know\know-rag\src\know_rag\config.py"
with open(output_path, 'w', encoding='utf-8') as f:
    f.write(final_content)
print(f"Written to {output_path}")
