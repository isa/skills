"""Make Blender's embedded FBX media references relative while preserving binary payloads."""
import os
import struct


def make_portable(path):
    data = path.read_bytes()
    prefix = os.fsencode(path.parent) + os.fsencode(os.sep)
    if prefix not in data:
        return
    version = struct.unpack_from('<I', data, 23)[0]
    header = struct.Struct('<IIIB' if version < 7500 else '<QQQB')
    result = bytearray(data[:27])

    def record(at):
        end, count, length, name_size = header.unpack_from(data, at)
        if not end:
            result.extend(data[at:at+header.size])
            return at + header.size, False
        out = len(result)
        body = at + header.size + name_size
        result.extend(data[at:body])
        props = data[body:body+length]
        # Each FBX string stores 'S', a little-endian length, then UTF-8 bytes.
        # Only rewrite complete string properties beginning with the staging path.
        if prefix in props:
            rewritten = bytearray()
            i = 0
            for _ in range(count):
                kind = props[i:i+1]
                if kind in (b'S', b'R'):
                    size = struct.unpack_from('<I', props, i+1)[0]
                    j = i + 5 + size
                    if kind == b'S' and props.startswith(prefix, i+5):
                        value = props[i+5+len(prefix):j].replace(b'\\', b'/')
                        rewritten.extend(b'S' + struct.pack('<I', len(value)) + value)
                        i = j
                        continue
                elif kind in (b'i', b'l', b'f', b'd', b'b', b'c'):
                    j = i + 13 + struct.unpack_from('<I', props, i+9)[0]
                else:
                    j = i + 1 + {b'B':1,b'C':1,b'Z':1,b'Y':2,b'I':4,b'L':8,b'F':4,b'D':8}[kind]
                rewritten.extend(props[i:j])
                i = j
            props = rewritten
        result.extend(props)
        cursor = body + length
        while cursor < end:
            cursor, _ = record(cursor)
        header.pack_into(result, out, len(result), count, len(props), name_size)
        return end, True

    cursor, more = 27, True
    while more:
        cursor, more = record(cursor)
    result.extend(data[cursor:cursor+20])
    result.extend(bytes(16 - len(result) % 16))
    result.extend(data[-140:])
    path.write_bytes(result)
